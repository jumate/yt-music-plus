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
 * Entries with approved === false are skipped.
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

    if (Array.isArray(playlist.warnings)) {
      playlist.warnings.forEach((warning) => console.warn(`[Import] ${warning}`));
    }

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
 * Executes actions sequentially, continuing on individual failures.
 * @param {Array<Object>} actions - Actions produced by parseChangesJson
 * @param {Object} apiClient - Client exposing addTracks/removeTracksByVideoIds
 * @param {Function} [onProgress] - Callback invoked with (done, total)
 * @returns {Promise<Array<Object>>} Per-action results
 */
export async function executeActions(actions, apiClient, onProgress) {
  const list = Array.isArray(actions) ? actions : [];
  const total = list.length;
  const results = [];

  for (let index = 0; index < total; index += 1) {
    const action = list[index];

    try {
      let response;
      if (action.type === CONSTANTS.IMPORT.ACTIONS.ADD) {
        response = await apiClient.addTracks(action.playlistId, [action.videoId]);
      } else if (action.type === CONSTANTS.IMPORT.ACTIONS.REMOVE) {
        response = await apiClient.removeTracksByVideoIds(action.playlistId, [action.videoId]);
      } else {
        throw new Error(`Unknown action type: ${action.type}`);
      }
      results.push({ success: true, action, response });
    } catch (error) {
      results.push({ success: false, action, error: error.message });
    }

    if (typeof onProgress === 'function') {
      onProgress(index + 1, total);
    }
  }

  return results;
}
