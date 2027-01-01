import { CONSTANTS } from '../utils/constants.js';

/**
 * Builds a single change action from a JSON entry.
 * @param {string} type - Action type ('add' or 'remove')
 * @param {string} playlistId - Target playlist ID
 * @param {Object} entry - Change entry from the JSON file
 * @returns {Object|null}
 */
function buildAction(type, playlistId, entry) {
  if (!entry || !entry.video_id) return null;

  const action = {
    type,
    playlistId,
    videoId: entry.video_id
  };

  if (entry.title !== undefined) action.title = entry.title;
  if (entry.artist !== undefined) action.artist = entry.artist;

  return action;
}

/**
 * Parses a changes JSON string into an ordered list of actions.
 * For each playlist, remove actions are emitted before add actions.
 * Entries with approved === false are skipped. The `warnings` field is ignored.
 * @param {string} jsonString - Raw JSON contents
 * @returns {Array<Object>} Ordered actions
 */
export function parseChangesJson(jsonString) {
  let data;
  try {
    data = JSON.parse(jsonString);
  } catch (error) {
    throw new Error(`Invalid changes JSON: ${error.message}`);
  }

  if (!data || data.version !== CONSTANTS.IMPORT.SUPPORTED_VERSION) {
    throw new Error(`Unsupported changes JSON version. Expected version ${CONSTANTS.IMPORT.SUPPORTED_VERSION}.`);
  }

  const playlists = Array.isArray(data.playlists) ? data.playlists : [];
  const actions = [];

  for (const playlist of playlists) {
    if (!playlist) continue;

    const playlistId = playlist.playlist_id;
    const removeEntries = Array.isArray(playlist.remove) ? playlist.remove : [];
    const addEntries = Array.isArray(playlist.add) ? playlist.add : [];

    for (const entry of removeEntries) {
      if (!entry || entry.approved === false) continue;
      const action = buildAction(CONSTANTS.IMPORT.ACTIONS.REMOVE, playlistId, entry);
      if (action) actions.push(action);
    }

    for (const entry of addEntries) {
      if (!entry || entry.approved === false) continue;
      const action = buildAction(CONSTANTS.IMPORT.ACTIONS.ADD, playlistId, entry);
      if (action) actions.push(action);
    }
  }

  return actions;
}

/**
 * Summarizes per-action results into counts and failure details.
 * A result with success && skipped counts as skipped (not succeeded, not failed).
 * @param {Array<Object>} results - Results from executeActions
 * @returns {{total: number, succeeded: number, skipped: number, failed: number, failures: Array<Object>}}
 */
export function summarizeResults(results) {
  const list = Array.isArray(results) ? results : [];
  const failures = list.filter((result) => !result?.success);
  const skipped = list.filter((result) => result?.success && result?.skipped).length;

  return {
    total: list.length,
    succeeded: list.length - skipped - failures.length,
    skipped,
    failed: failures.length,
    failures
  };
}

/**
 * Executes actions grouped per playlist (removes before adds in each playlist).
 * Each playlist is processed with a single remove batch and a single add batch,
 * so the playlist state is fetched once per playlist instead of once per action.
 * A remove without matches is reported as skipped (success: true, skipped: true).
 * Failures are recorded per action and do not stop the remaining actions.
 * @param {Array<Object>} actions - Actions produced by parseChangesJson
 * @param {Object} apiClient - Client exposing addTracks/removeTracksByVideoIds
 * @param {Function} [onProgress] - Callback invoked with (done, total)
 * @param {Object} [logger] - Logger object with a log() method (defaults to console)
 * @param {Object} [options] - Options: { simulate: boolean } runs read-only (no changes applied)
 * @returns {Promise<Array<Object>>} Per-action results in the original action order
 */
export async function executeActions(actions, apiClient, onProgress, logger = console, options = {}) {
  const list = Array.isArray(actions) ? actions : [];
  const total = list.length;
  const results = new Array(total);
  const simulate = !!options.simulate;
  const simulatedFlag = simulate ? { simulated: true } : {};
  let done = 0;

  const log = (message) => {
    if (logger && typeof logger.log === 'function') {
      logger.log(`[Import] ${message}`);
    }
  };

  const reportProgress = () => {
    done += 1;
    if (typeof onProgress === 'function') onProgress(done, total);
  };

  /**
   * Runs a batch call; if it fails, retries each video id individually so a
   * single bad video does not fail the whole playlist batch.
   * @returns {Promise<Map<string, {success: boolean, skipped?: boolean, response?: any, error?: string}>>}
   */
  const runBatchWithFallback = async (playlistId, videoIds, batchCall, singleCall, failureMessage, classifyUnavailable = null) => {
    const outcome = new Map();

    const ensureOk = (response) => {
      if (response === false) throw new Error(failureMessage);
      return response;
    };

    const isUnavailable = async (videoId) => {
      if (!classifyUnavailable) return false;
      try {
        return await classifyUnavailable(videoId);
      } catch (checkError) {
        return false;
      }
    };

    try {
      const response = ensureOk(await batchCall(videoIds));
      const skippedIds = new Set(Array.isArray(response?.skipped) ? response.skipped : []);
      const unavailableIds = new Set(Array.isArray(response?.unavailable) ? response.unavailable : []);
      videoIds.forEach((videoId) => {
        const unavailable = unavailableIds.has(videoId);
        outcome.set(videoId, {
          success: true,
          skipped: skippedIds.has(videoId) || unavailable,
          unavailable,
          response
        });
      });
      return outcome;
    } catch (error) {
      if (videoIds.length <= 1) {
        for (const videoId of videoIds) {
          if (await isUnavailable(videoId)) {
            outcome.set(videoId, { success: true, skipped: true, unavailable: true });
          } else {
            outcome.set(videoId, { success: false, error: error.message });
          }
        }
        return outcome;
      }

      log(`Batch for playlist ${playlistId} failed (${error.message}); retrying ${videoIds.length} action(s) individually`);
      for (const videoId of videoIds) {
        if (await isUnavailable(videoId)) {
          outcome.set(videoId, { success: true, skipped: true, unavailable: true });
          continue;
        }
        try {
          const response = ensureOk(await singleCall(videoId));
          const skipped = (Array.isArray(response?.skipped) && response.skipped.includes(videoId))
            || (Array.isArray(response?.unavailable) && response.unavailable.includes(videoId));
          outcome.set(videoId, { success: true, skipped, unavailable: false, response });
        } catch (singleError) {
          if (await isUnavailable(videoId)) {
            outcome.set(videoId, { success: true, skipped: true, unavailable: true });
          } else {
            outcome.set(videoId, { success: false, error: singleError.message });
          }
        }
      }
      return outcome;
    }
  };

  const classifyUnavailableVideo = (apiClient && typeof apiClient.isVideoPlayable === 'function')
    ? async (videoId) => (await apiClient.isVideoPlayable(videoId)) === false
    : null;

  const groups = new Map();
  list.forEach((action, index) => {
    if (!groups.has(action.playlistId)) groups.set(action.playlistId, []);
    groups.get(action.playlistId).push({ action, index });
  });

  for (const [playlistId, entries] of groups) {
    const removeEntries = entries.filter(({ action }) => action.type === CONSTANTS.IMPORT.ACTIONS.REMOVE);
    const addEntries = entries.filter(({ action }) => action.type === CONSTANTS.IMPORT.ACTIONS.ADD);
    const unknownEntries = entries.filter(({ action }) =>
      action.type !== CONSTANTS.IMPORT.ACTIONS.REMOVE && action.type !== CONSTANTS.IMPORT.ACTIONS.ADD);

    for (const { action, index } of unknownEntries) {
      const error = `Unknown action type: ${action.type}`;
      results[index] = { success: false, action, error };
      log(`FAIL ${action.type} ${playlistId} ${action.videoId}: ${error}`);
      reportProgress();
    }

    if (removeEntries.length > 0) {
      const videoIds = [...new Set(removeEntries.map(({ action }) => action.videoId))];
      const outcome = await runBatchWithFallback(
        playlistId,
        videoIds,
        (ids) => apiClient.removeTracksByVideoIds(playlistId, ids, { dryRun: simulate }),
        (id) => apiClient.removeTracksByVideoIds(playlistId, [id], { dryRun: simulate }),
        `Failed to remove tracks from playlist ${playlistId}`
      );

      removeEntries.forEach(({ action, index }) => {
        const result = outcome.get(action.videoId);
        if (result.success) {
          if (result.skipped) {
            results[index] = { success: true, skipped: true, ...simulatedFlag, action, response: result.response };
            log(`SKIP remove ${playlistId} ${action.videoId} (not in playlist)`);
          } else {
            results[index] = { success: true, ...simulatedFlag, action, response: result.response };
            log(`OK remove ${playlistId} ${action.videoId}`);
          }
        } else {
          results[index] = { success: false, ...simulatedFlag, action, error: result.error };
          log(`FAIL remove ${playlistId} ${action.videoId}: ${result.error}`);
        }
        reportProgress();
      });
    }

    if (addEntries.length > 0) {
      const videoIds = [...new Set(addEntries.map(({ action }) => action.videoId))];
      const outcome = await runBatchWithFallback(
        playlistId,
        videoIds,
        (ids) => apiClient.addTracks(playlistId, ids, { dryRun: simulate }),
        (id) => apiClient.addTracks(playlistId, [id], { dryRun: simulate }),
        `Failed to add tracks to playlist ${playlistId}`,
        classifyUnavailableVideo
      );

      addEntries.forEach(({ action, index }) => {
        const result = outcome.get(action.videoId);
        if (result.success) {
          if (result.skipped) {
            results[index] = { success: true, skipped: true, ...(result.unavailable ? { unavailable: true } : {}), ...simulatedFlag, action, response: result.response };
            log(`SKIP add ${playlistId} ${action.videoId} (${result.unavailable ? 'video unavailable' : 'already in playlist'})`);
          } else {
            results[index] = { success: true, ...simulatedFlag, action, response: result.response };
            log(`OK add ${playlistId} ${action.videoId}`);
          }
        } else {
          results[index] = { success: false, ...simulatedFlag, action, error: result.error };
          log(`FAIL add ${playlistId} ${action.videoId}: ${result.error}`);
        }
        reportProgress();
      });
    }
  }

  return results;
}
