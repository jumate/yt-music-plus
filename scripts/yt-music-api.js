import { YTMusicParser } from './yt-music-parser.js';
import { CONSTANTS } from '../utils/constants.js';

/**
 * YTMusicAPI - Handles all YouTube Music API interactions
 * Provides methods for playlist management, search, and item manipulation
 */
export class YTMusicAPI {
  constructor() {
    this.baseURL = CONSTANTS.API.INNERTUBE_ENDPOINT;
    this.authToken = null;
  }

  /**
   * Checks if authentication token is set
   * @returns {boolean}
   */
  isAuthTokenSet() {
    return !!this.authToken;
  }

  /**
   * Builds an Error for a failed HTTP response, appending the server's error
   * message when available (helps diagnosing 400 responses from edit_playlist).
   * @private
   */
  async #buildHttpError(response) {
    let detail = '';
    try {
      if (typeof response.text === 'function') {
        const raw = await response.text();
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            detail = parsed?.error?.message || parsed?.error?.status || '';
          } catch (parseError) {
            detail = raw.slice(0, 200);
          }
        }
      }
    } catch (readError) {
      // Body could not be read; keep the status-only message
    }

    const suffix = detail ? ` - ${detail}` : '';
    const error = new Error(`HTTP error! status: ${response.status}${suffix}`);
    error.status = response.status;
    if (response.status === 401 || response.status === 403) {
      error.isTokenExpired = true;
    }
    return error;
  }

  /**
   * Makes a GET request to the YouTube Music API
   * @async
   */
  async makeGetRequest(endpoint, params = {}) {
    const url = new URL(this.baseURL + endpoint);
    Object.entries(params).forEach(([key, value]) => {
      url.searchParams.append(key, value);
    });

    const headers = {};
    if (this.authToken) {
      headers.Authorization = this.authToken;
    }

    const response = await fetch(url, {
      method: 'GET',
      credentials: 'same-origin',
      headers
    });

    if (!response.ok) {
      throw await this.#buildHttpError(response);
    }

    const data = await response.json();
    if (data && data.error && (data.error.code === 401 || data.error.code === 403)) {
      const error = new Error(data.error.message || `API error! status: ${data.error.code}`);
      error.status = data.error.code;
      error.isTokenExpired = true;
      throw error;
    }
    return data;
  }

  /**
   * Makes a POST request to the YouTube Music API
   * @async
   */
  async makePostRequest(endpoint, body = {}) {
    const url = this.baseURL + endpoint;

    const headers = {
      'Content-Type': 'application/json',
      accept: '*/*'
    };

    if (this.authToken) {
      headers.Authorization = this.authToken;
    }

    const response = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify(body)
    });

    if (!response.ok) {
      throw await this.#buildHttpError(response);
    }

    const data = await response.json();
    if (data && data.error && (data.error.code === 401 || data.error.code === 403)) {
      const error = new Error(data.error.message || `API error! status: ${data.error.code}`);
      error.status = data.error.code;
      error.isTokenExpired = true;
      throw error;
    }
    return data;
  }

  /**
   * Sets authentication token for API requests
   */
  setAuthToken(token) {
    this.authToken = token;
  }

  /**
   * Gets Innertube context from page configuration
   */
  getInnertubeContext() {
    return window.ytcfg?.data_?.INNERTUBE_CONTEXT || window.ytcfg?.INNERTUBE_CONTEXT || {};
  }

  async fetchBrowsePlaylists(browseId) {
    return this.makePostRequest('/youtubei/v1/browse?prettyPrint=false', {
      context: this.getInnertubeContext(),
      browseId: browseId
    });
  }

  /**
   * Fetches playlists for the current user
   * @async
   * @param {boolean} onlyEditable - Whether to only return editable playlists
   * @returns {Promise<Array<Playlist>>}
   */
  async getPlaylists(onlyEditable = false) {
    let lastError = null;
    const allPlaylists = new Map();

    for (const browseId of CONSTANTS.API.PLAYLIST_BROWSE_IDS) {
      try {
        const response = await this.fetchBrowsePlaylists(browseId);
        // Always parse all to ensure we have full counts in the future if needed,
        // but we filter here to keep the API contract.
        const playlists = YTMusicParser.parsePlaylistsFromResponse(response, false);
        playlists.forEach(p => {
          if (!allPlaylists.has(p.id)) {
            allPlaylists.set(p.id, p);
          } else if (p.isEditable) {
            // Prefer editable version if duplicate ID found
            allPlaylists.set(p.id, p);
          }
        });
      } catch (error) {
        lastError = error;
      }
    }

    const result = Array.from(allPlaylists.values());
    if (result.length > 0) {
      return onlyEditable ? result.filter(p => p.isEditable) : result;
    }

    if (lastError) throw lastError;
    return [];
  }

  /**
   * Fetches all editable playlists for the current user
   * @deprecated Use getPlaylists(true)
   * @async
   * @returns {Promise<Array<Playlist>>}
   */
  async getEditablePlaylists() {
    return this.getPlaylists(true);
  }

  /**
   * Fetches continuation items from a paginated response
   * @async
   */
  async getContinuationItems(continuationToken) {
    try {
      const response = await this.makePostRequest('/youtubei/v1/browse?prettyPrint=false', {
        context: this.getInnertubeContext(),
        continuation: continuationToken
      });

      return response;
    } catch (error) {
      throw error;
    }
  }

  /**
   * Fetches all items in a playlist, handling pagination
   * @async
   * @param {string} playlistId - The ID of the playlist
   * @returns {Promise<Array<Track>>}
   */
  async getPlaylistItems(playlistId) {
    try {
      const browseId = playlistId.startsWith('VL') ? playlistId : `VL${playlistId}`;
      const response = await this.makePostRequest('/youtubei/v1/browse?prettyPrint=false', {
        context: this.getInnertubeContext(),
        browseId
      });

      let allItems = [];
      const records = this.extractPlaylistShelfRecords(response);
      const items = YTMusicParser.parsePlaylistItemsFromResponse(records);
      allItems = allItems.concat(items);

      let continuationToken = this.findContinuationToken(records, response);
      const seenTokens = new Set();

      while (continuationToken && !seenTokens.has(continuationToken)) {
        seenTokens.add(continuationToken);

        const continuationResponse = await this.getContinuationItems(continuationToken);
        const continuationRecords = this.extractContinuationRecords(continuationResponse);

        if (!continuationRecords || continuationRecords.length === 0) break;

        const continuationItems = YTMusicParser.parsePlaylistItemsFromResponse(continuationRecords);
        if (continuationItems.length === 0) break;

        allItems = allItems.concat(continuationItems);

        const nextToken = this.findContinuationToken(continuationRecords, continuationResponse);
        if (nextToken === continuationToken) break;
        continuationToken = nextToken;
      }

      // Deduplicate items by unique key (playlistSetVideoId or videoId+name)
      const seenKeys = new Set();
      const uniqueItems = [];
      for (const item of allItems) {
        const key = item.playlistSetVideoId || (item.videoId ? `${item.videoId}_${item.name}` : null);
        if (key) {
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);
        }
        uniqueItems.push(item);
      }

      return uniqueItems;
    } catch (error) {
      throw error;
    }
  }

  extractPlaylistShelfRecords(response) {
    if (!response) return [];

    const contents = response?.contents?.twoColumnBrowseResultsRenderer?.secondaryContents
      ?.sectionListRenderer?.contents;

    if (Array.isArray(contents)) {
      const shelf = contents.find(section => section?.musicPlaylistShelfRenderer)
        ?.musicPlaylistShelfRenderer?.contents;
      if (Array.isArray(shelf)) return shelf;
    }

    const continuationShelf = response?.continuationContents?.musicPlaylistShelfContinuation?.contents;
    if (Array.isArray(continuationShelf)) return continuationShelf;

    return [];
  }

  extractContinuationRecords(response) {
    if (!response) return [];

    const actions = response?.onResponseReceivedActions || response?.onResponseReceivedEndpoints || [];
    if (Array.isArray(actions)) {
      for (const action of actions) {
        const items = action?.appendContinuationItemsAction?.continuationItems
          || action?.reloadContinuationItemsAction?.continuationItems
          || action?.continuationItems;
        if (Array.isArray(items)) return items;
      }
    }

    const continuationShelf = response?.continuationContents?.musicPlaylistShelfContinuation?.contents;
    if (Array.isArray(continuationShelf)) return continuationShelf;

    return [];
  }

  findContinuationToken(items, response = null) {
    // 1. Check items array for continuationItemRenderer (common in continuation responses)
    if (Array.isArray(items)) {
      for (const item of items) {
        const renderer = item?.continuationItemRenderer;
        if (!renderer) continue;

        // Path A: Direct continuationEndpoint
        let token = renderer?.continuationEndpoint?.continuationCommand?.token
          || renderer?.continuationEndpoint?.token;
        
        // Path B: Nested in commandExecutorCommand (discovered in some responses)
        if (!token && renderer?.continuationEndpoint?.commandExecutorCommand?.commands) {
          const commands = renderer.continuationEndpoint.commandExecutorCommand.commands;
          const contCommand = commands.find(c => c?.continuationCommand?.token);
          token = contCommand?.continuationCommand?.token;
        }

        if (token) return token;
      }
    }

    // 2. Check response for continuations property (common in initial browse response)
    if (response) {
      // Path C: Browse response structure
      const browseContinuations = response?.contents?.twoColumnBrowseResultsRenderer?.secondaryContents
        ?.sectionListRenderer?.contents?.find(c => c?.musicPlaylistShelfRenderer)
        ?.musicPlaylistShelfRenderer?.continuations;
      
      if (browseContinuations?.[0]?.nextContinuationData?.continuation) {
        return browseContinuations[0].nextContinuationData.continuation;
      }

      // Path D: Continuation response structure
      const continuationContinuations = response?.continuationContents?.musicPlaylistShelfContinuation?.continuations;
      if (continuationContinuations?.[0]?.nextContinuationData?.continuation) {
        return continuationContinuations[0].nextContinuationData.continuation;
      }
    }

    return null;
  }

  /**
   * Searches for music on YouTube Music
   * @async
   */
  async searchMusic(query) {
    const queryString = typeof query.toSearchQuery === 'function' 
      ? query.toSearchQuery() 
      : query.name;

    try {
      return await this.makePostRequest('/youtubei/v1/search?prettyPrint=false', {
        context: this.getInnertubeContext(),
        query: queryString.trim()
      });
    } catch (error) {
      throw error;
    }
  }

  /**
   * Finds the best search result from search response
   * @param {Object} searchResponse - API search response
   * @param {Object|Track} originalQuery - The original query
   * @param {number} similarityThreshold - Similarity threshold
   * @returns {Track|null}
   */
  getBestSearchResult(searchResponse, originalQuery, similarityThreshold = CONSTANTS.API.SIMILARITY_THRESHOLD) {
    return YTMusicParser.getBestSearchResult(searchResponse, originalQuery, similarityThreshold);
  }
/**
 * Adds multiple videos to a playlist
 * @async
 * @param {string} playlistId - The ID of the playlist
 * @param {Array<string>} videoIds - Array of video IDs to add
 * @returns {Promise<boolean>}
 */
async addItemsToPlaylist(playlistId, videoIds) {
  if (!videoIds || videoIds.length === 0) return true;

  try {
    const response = await this.makePostRequest('/youtubei/v1/browse/edit_playlist?prettyPrint=false', {
      context: this.getInnertubeContext(),
      actions: videoIds.map(videoId => ({
        action: 'ACTION_ADD_VIDEO',
        addedVideoId: videoId,
        dedupeOption: 'DEDUPE_OPTION_SKIP'
      })),
      playlistId: playlistId
    });

    return response?.status === 'STATUS_SUCCEEDED';
  } catch (error) {
    throw error;
  }
}

/**
 * Adds a video to a playlist
...
   * @async
   */
  async addItemToPlaylist(playlistId, videoId) {
    try {
      const response = await this.makePostRequest('/youtubei/v1/browse/edit_playlist?prettyPrint=false', {
        context: this.getInnertubeContext(),
        actions: [
          {
            action: 'ACTION_ADD_VIDEO',
            addedVideoId: videoId,
            dedupeOption: 'DEDUPE_OPTION_SKIP'
          }
        ],
        playlistId: playlistId
      });

      return response?.status === 'STATUS_SUCCEEDED';
    } catch (error) {
      throw error;
    }
  }
/**
 * Removes multiple videos from a playlist
 * @async
 * @param {string} playlistId - The ID of the playlist
 * @param {Array<{videoId: string, setVideoId: string}>} items - Array of objects with videoId and setVideoId
 * @returns {Promise<boolean>}
 */
async removeItemsFromPlaylist(playlistId, items) {
  if (!items || items.length === 0) return true;

  try {
    const response = await this.makePostRequest('/youtubei/v1/browse/edit_playlist?prettyPrint=false', {
      context: this.getInnertubeContext(),
      actions: items.map(item => ({
        action: 'ACTION_REMOVE_VIDEO',
        removedVideoId: item.videoId,
        setVideoId: item.setVideoId
      })),
      playlistId: playlistId
    });

    return response?.status === 'STATUS_SUCCEEDED';
  } catch (error) {
    throw error;
  }
}

/**
 * Removes a video from a playlist
...
   * @async
   */
  async removeItemFromPlaylist(playlistId, videoId, playlistSetVideoId) {
    try {
      const response = await this.makePostRequest('/youtubei/v1/browse/edit_playlist?prettyPrint=false', {
        context: this.getInnertubeContext(),
        actions: [
          {
            action: 'ACTION_REMOVE_VIDEO',
            removedVideoId: videoId,
            setVideoId: playlistSetVideoId
          }
        ],
        playlistId: playlistId
      });

      const success = response?.status === 'STATUS_SUCCEEDED';
      if (!success) throw new Error(`Failed to remove video from playlist`);

      return success;
    } catch (error) {
      throw error;
    }
  }

  /**
   * Checks whether a video can be played (and therefore added to a playlist).
   * Returns null when the playability could not be determined.
   * @async
   * @param {string} videoId - YouTube video ID
   * @returns {Promise<boolean|null>}
   */
  async isVideoPlayable(videoId) {
    if (!videoId) return false;

    try {
      const response = await this.makePostRequest('/youtubei/v1/player?prettyPrint=false', {
        context: this.getInnertubeContext(),
        videoId
      });

      const status = response?.playabilityStatus?.status;
      if (!status) return null;
      if (status === 'OK') return true;
      if (status === 'ERROR' || status === 'UNPLAYABLE') return false;
      return null;
    } catch (error) {
      if (error?.isTokenExpired || error?.status === 401 || error?.status === 403) throw error;
      if (error?.status === 400) return false;
      return null;
    }
  }

  /**
   * Adds tracks to a playlist, skipping video ids that already exist in it.
   * Dedupe is done client-side because YouTube Music does not reliably honor
   * DEDUPE_OPTION_SKIP, so re-running an import never creates duplicates.
   * When dryRun is set, unplayable video ids (deleted/private videos) are also
   * reported in `unavailable` so previews match what a real run would do.
   * @async
   * @param {string} playlistId - The ID of the playlist
   * @param {Array<string>} videoIds - Array of video IDs to add
   * @param {{ dryRun?: boolean }} [options] - dryRun: compute what would be added without applying
   * @returns {Promise<{added: number, skipped: Array<string>, unavailable: Array<string>}>}
   */
  async addTracks(playlistId, videoIds, { dryRun = false } = {}) {
    if (!videoIds || videoIds.length === 0) return { added: 0, skipped: [], unavailable: [] };

    const items = await this.getPlaylistItems(playlistId);
    const existing = new Set(items.map((item) => item?.videoId).filter(Boolean));
    const uniqueIds = [...new Set(videoIds)];
    const skipped = uniqueIds.filter((videoId) => existing.has(videoId));
    let toAdd = uniqueIds.filter((videoId) => !existing.has(videoId));
    const unavailable = [];

    if (dryRun && toAdd.length > 0) {
      const checks = await Promise.all(toAdd.map(async (videoId) => [videoId, await this.isVideoPlayable(videoId)]));
      const playable = checks.filter(([, isPlayable]) => isPlayable !== false).map(([videoId]) => videoId);
      unavailable.push(...checks.filter(([, isPlayable]) => isPlayable === false).map(([videoId]) => videoId));
      toAdd = playable;
    }

    if (toAdd.length > 0 && !dryRun) {
      const success = await this.addItemsToPlaylist(playlistId, toAdd);
      if (!success) {
        throw new Error(`Failed to add tracks to playlist ${playlistId}`);
      }
    }

    return { added: toAdd.length, skipped, unavailable };
  }

  /**
   * Removes tracks from a playlist by video ID.
   * Resolves each setVideoId from the current playlist state.
   * Video ids that are not present are returned in `skipped` instead of failing.
   * @async
   * @param {string} playlistId - The ID of the playlist
   * @param {Array<string>} videoIds - Array of video IDs to remove
   * @param {{ dryRun?: boolean }} [options] - dryRun: compute what would be removed without applying
   * @returns {Promise<{removed: number, skipped: Array<string>}>}
   */
  async removeTracksByVideoIds(playlistId, videoIds, { dryRun = false } = {}) {
    if (!videoIds || videoIds.length === 0) return { removed: 0, skipped: [] };

    const items = await this.getPlaylistItems(playlistId);
    const wanted = new Set(videoIds);
    const matches = [];
    const matchedIds = new Set();

    for (const item of items) {
      if (!item?.videoId || !item?.playlistSetVideoId) continue;
      if (!wanted.has(item.videoId) || matchedIds.has(item.videoId)) continue;
      matchedIds.add(item.videoId);
      matches.push({ videoId: item.videoId, setVideoId: item.playlistSetVideoId });
    }

    const skipped = videoIds.filter((videoId) => !matchedIds.has(videoId));

    if (matches.length > 0 && !dryRun) {
      const success = await this.removeItemsFromPlaylist(playlistId, matches);
      if (!success) {
        throw new Error(`Failed to remove tracks from playlist ${playlistId}`);
      }
    }

    return { removed: matches.length, skipped };
  }

  /**
   * Extracts playlist ID from current page URL
   */
  getCurrentPlaylistIdFromURL() {
    const urlParams = new URLSearchParams(window.location.search);
    return urlParams.get('list');
  }
}
