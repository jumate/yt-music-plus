import { describe, it, expect, vi, beforeEach } from 'vitest';
import { parseChangesJson, executeActions, summarizeResults } from '../../scripts/change-importer.js';

const buildJson = (overrides = {}) => JSON.stringify({
  version: 1,
  playlists: [
    {
      name: 'Playlist A',
      playlist_id: 'PLA',
      add: [
        { video_id: 'add1', title: 'Song A', artist: 'Artist A', approved: true },
        { video_id: 'add2', title: 'Song B', artist: 'Artist B', approved: false }
      ],
      remove: [
        { video_id: 'rem1', title: 'Old A', artist: 'Artist A', approved: true },
        { video_id: 'rem2', title: 'Old B', artist: 'Artist B', approved: false }
      ],
      warnings: ['duplicate found']
    }
  ],
  ...overrides
});

const makeClient = () => ({
  addTracks: vi.fn().mockResolvedValue({ added: 0, skipped: [] }),
  removeTracksByVideoIds: vi.fn().mockResolvedValue({ removed: 0, skipped: [] })
});

describe('change-importer', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('parseChangesJson', () => {
    it('throws on invalid JSON', () => {
      expect(() => parseChangesJson('{invalid')).toThrow(/Invalid changes JSON/);
    });

    it('throws on unsupported version', () => {
      expect(() => parseChangesJson(JSON.stringify({ version: 2, playlists: [] })))
        .toThrow(/Unsupported changes JSON version/);
    });

    it('emits remove actions before add actions and skips unapproved entries', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const actions = parseChangesJson(buildJson());

      expect(actions).toEqual([
        { type: 'remove', playlistId: 'PLA', videoId: 'rem1', title: 'Old A', artist: 'Artist A' },
        { type: 'add', playlistId: 'PLA', videoId: 'add1', title: 'Song A', artist: 'Artist A' }
      ]);
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('skips entries without a video_id', () => {
      const json = JSON.stringify({
        version: 1,
        playlists: [{ playlist_id: 'PLA', add: [{ title: 'No id', approved: true }], remove: [] }]
      });
      expect(parseChangesJson(json)).toEqual([]);
    });

    it('handles missing playlists array', () => {
      expect(parseChangesJson(JSON.stringify({ version: 1 }))).toEqual([]);
    });
  });

  describe('summarizeResults', () => {
    it('counts succeeded, skipped and failed results', () => {
      const results = [
        { success: true, action: { type: 'add' } },
        { success: true, skipped: true, action: { type: 'remove' } },
        { success: false, action: { type: 'add' }, error: 'boom' }
      ];
      const summary = summarizeResults(results);
      expect(summary).toMatchObject({ total: 3, succeeded: 1, skipped: 1, failed: 1 });
      expect(summary.failures).toEqual([results[2]]);
    });

    it('handles empty or non-array input', () => {
      expect(summarizeResults(null)).toEqual({ total: 0, succeeded: 0, skipped: 0, failed: 0, failures: [] });
    });
  });

  describe('executeActions', () => {
    it('batches removes and adds per playlist, removes first, and reports progress', async () => {
      const apiClient = makeClient();
      apiClient.removeTracksByVideoIds.mockResolvedValue({ removed: 2, skipped: [] });
      apiClient.addTracks.mockResolvedValue({ added: 2, skipped: [] });
      const onProgress = vi.fn();
      const logger = { log: vi.fn() };
      const actions = [
        { type: 'remove', playlistId: 'PLA', videoId: 'r1' },
        { type: 'remove', playlistId: 'PLA', videoId: 'r2' },
        { type: 'add', playlistId: 'PLA', videoId: 'a1' },
        { type: 'add', playlistId: 'PLA', videoId: 'a2' }
      ];

      const results = await executeActions(actions, apiClient, onProgress, logger);

      expect(apiClient.removeTracksByVideoIds).toHaveBeenCalledTimes(1);
      expect(apiClient.removeTracksByVideoIds).toHaveBeenCalledWith('PLA', ['r1', 'r2'], { dryRun: false });
      expect(apiClient.addTracks).toHaveBeenCalledTimes(1);
      expect(apiClient.addTracks).toHaveBeenCalledWith('PLA', ['a1', 'a2'], { dryRun: false });
      expect(results[0]).toEqual({ success: true, action: actions[0], response: { removed: 2, skipped: [] } });
      expect(results[2]).toEqual({ success: true, action: actions[2], response: { added: 2, skipped: [] } });
      expect(onProgress).toHaveBeenNthCalledWith(1, 1, 4);
      expect(onProgress).toHaveBeenNthCalledWith(4, 4, 4);
      expect(logger.log).toHaveBeenCalledTimes(4);
    });

    it('processes removes before adds even if actions arrive in another order', async () => {
      const apiClient = makeClient();
      const onProgress = vi.fn();
      const actions = [
        { type: 'add', playlistId: 'PLA', videoId: 'a1' },
        { type: 'remove', playlistId: 'PLA', videoId: 'r1' }
      ];

      await executeActions(actions, apiClient, onProgress, { log: vi.fn() });

      expect(apiClient.removeTracksByVideoIds.mock.invocationCallOrder[0])
        .toBeLessThan(apiClient.addTracks.mock.invocationCallOrder[0]);
    });

    it('marks removes without matches as skipped with success true', async () => {
      const apiClient = makeClient();
      apiClient.removeTracksByVideoIds.mockResolvedValue({ removed: 1, skipped: ['r2'] });
      const actions = [
        { type: 'remove', playlistId: 'PLA', videoId: 'r1' },
        { type: 'remove', playlistId: 'PLA', videoId: 'r2' }
      ];

      const results = await executeActions(actions, apiClient, null, { log: vi.fn() });

      expect(results[0]).toEqual({ success: true, action: actions[0], response: { removed: 1, skipped: ['r2'] } });
      expect(results[1]).toEqual({ success: true, skipped: true, action: actions[1], response: { removed: 1, skipped: ['r2'] } });
      expect(summarizeResults(results)).toMatchObject({ total: 2, succeeded: 1, skipped: 1, failed: 0, failures: [] });
    });

    it('continues with other batches when a remove batch fails', async () => {
      const apiClient = makeClient();
      apiClient.removeTracksByVideoIds.mockRejectedValue(new Error('remove failed'));
      const actions = [
        { type: 'remove', playlistId: 'PLA', videoId: 'r1' },
        { type: 'add', playlistId: 'PLA', videoId: 'a1' },
        { type: 'add', playlistId: 'PLB', videoId: 'b1' }
      ];

      const results = await executeActions(actions, apiClient, null, { log: vi.fn() });

      expect(results[0]).toEqual({ success: false, action: actions[0], error: 'remove failed' });
      expect(results[1].success).toBe(true);
      expect(results[2].success).toBe(true);
      expect(apiClient.addTracks).toHaveBeenCalledWith('PLA', ['a1'], { dryRun: false });
      expect(apiClient.addTracks).toHaveBeenCalledWith('PLB', ['b1'], { dryRun: false });
    });

    it('marks adds reported as skipped with success true', async () => {
      const apiClient = makeClient();
      apiClient.addTracks.mockResolvedValue({ added: 1, skipped: ['a2'] });
      const actions = [
        { type: 'add', playlistId: 'PLA', videoId: 'a1' },
        { type: 'add', playlistId: 'PLA', videoId: 'a2' }
      ];

      const results = await executeActions(actions, apiClient, null, { log: vi.fn() });

      expect(results[0]).toEqual({ success: true, action: actions[0], response: { added: 1, skipped: ['a2'] } });
      expect(results[1]).toEqual({ success: true, skipped: true, action: actions[1], response: { added: 1, skipped: ['a2'] } });
      expect(summarizeResults(results)).toMatchObject({ total: 2, succeeded: 1, skipped: 1, failed: 0 });
    });

    it('fails add actions when addTracks returns false', async () => {
      const apiClient = makeClient();
      apiClient.addTracks.mockResolvedValue(false);
      const actions = [{ type: 'add', playlistId: 'PLA', videoId: 'a1' }];

      const results = await executeActions(actions, apiClient, null, { log: vi.fn() });

      expect(results[0].success).toBe(false);
      expect(results[0].error).toContain('Failed to add tracks to playlist PLA');
    });

    it('records unknown action types as failures without blocking others', async () => {
      const apiClient = makeClient();
      const actions = [
        { type: 'unknown', playlistId: 'PLA', videoId: 'x' },
        { type: 'add', playlistId: 'PLA', videoId: 'a1' }
      ];

      const results = await executeActions(actions, apiClient, null, { log: vi.fn() });

      expect(results[0].success).toBe(false);
      expect(results[0].error).toContain('Unknown action type');
      expect(results[1].success).toBe(true);
    });

    it('deduplicates video ids within a batch', async () => {
      const apiClient = makeClient();
      const actions = [
        { type: 'add', playlistId: 'PLA', videoId: 'a1' },
        { type: 'add', playlistId: 'PLA', videoId: 'a1' }
      ];

      await executeActions(actions, apiClient, null, { log: vi.fn() });

      expect(apiClient.addTracks).toHaveBeenCalledWith('PLA', ['a1'], { dryRun: false });
    });

    it('passes dryRun to the api client and flags results as simulated when simulating', async () => {
      const apiClient = makeClient();
      apiClient.removeTracksByVideoIds.mockResolvedValue({ removed: 1, skipped: [] });
      apiClient.addTracks.mockResolvedValue({ added: 1, skipped: [] });
      const actions = [
        { type: 'remove', playlistId: 'PLA', videoId: 'r1' },
        { type: 'add', playlistId: 'PLA', videoId: 'a1' }
      ];

      const results = await executeActions(actions, apiClient, null, { log: vi.fn() }, { simulate: true });

      expect(apiClient.removeTracksByVideoIds).toHaveBeenCalledWith('PLA', ['r1'], { dryRun: true });
      expect(apiClient.addTracks).toHaveBeenCalledWith('PLA', ['a1'], { dryRun: true });
      expect(results[0]).toMatchObject({ success: true, simulated: true });
      expect(results[1]).toMatchObject({ success: true, simulated: true });
    });

    it('retries adds individually when the batch fails, so valid videos are still added', async () => {
      const apiClient = makeClient();
      apiClient.addTracks.mockImplementation(async (playlistId, videoIds) => {
        if (videoIds.length > 1) throw new Error('HTTP error! status: 400');
        if (videoIds[0] === 'bad') throw new Error('HTTP error! status: 400');
        return { added: 1, skipped: [] };
      });
      const actions = [
        { type: 'add', playlistId: 'PLA', videoId: 'ok1' },
        { type: 'add', playlistId: 'PLA', videoId: 'bad' },
        { type: 'add', playlistId: 'PLA', videoId: 'ok2' }
      ];

      const results = await executeActions(actions, apiClient, null, { log: vi.fn() });

      expect(results[0].success).toBe(true);
      expect(results[1]).toMatchObject({ success: false, error: 'HTTP error! status: 400' });
      expect(results[2].success).toBe(true);
      expect(apiClient.addTracks).toHaveBeenCalledWith('PLA', ['ok1'], { dryRun: false });
      expect(apiClient.addTracks).toHaveBeenCalledWith('PLA', ['bad'], { dryRun: false });
    });

    it('retries removes individually when the batch fails', async () => {
      const apiClient = makeClient();
      apiClient.removeTracksByVideoIds.mockImplementation(async (playlistId, videoIds) => {
        if (videoIds.length > 1) throw new Error('HTTP error! status: 400');
        if (videoIds[0] === 'rbad') throw new Error('HTTP error! status: 400');
        return { removed: 1, skipped: [] };
      });
      const actions = [
        { type: 'remove', playlistId: 'PLA', videoId: 'r1' },
        { type: 'remove', playlistId: 'PLA', videoId: 'rbad' }
      ];

      const results = await executeActions(actions, apiClient, null, { log: vi.fn() });

      expect(results[0].success).toBe(true);
      expect(results[1]).toMatchObject({ success: false, error: 'HTTP error! status: 400' });
    });

    it('does not retry individually when the batch only contains one video id', async () => {
      const apiClient = makeClient();
      apiClient.addTracks.mockRejectedValue(new Error('HTTP error! status: 400'));
      const actions = [{ type: 'add', playlistId: 'PLA', videoId: 'bad' }];

      const results = await executeActions(actions, apiClient, null, { log: vi.fn() });

      expect(results[0]).toMatchObject({ success: false, error: 'HTTP error! status: 400' });
      expect(apiClient.addTracks).toHaveBeenCalledTimes(1);
    });

    it('marks an add for an unplayable video as skipped instead of failed', async () => {
      const apiClient = makeClient();
      apiClient.addTracks.mockRejectedValue(new Error('HTTP error! status: 400'));
      apiClient.isVideoPlayable = vi.fn().mockResolvedValue(false);
      const actions = [{ type: 'add', playlistId: 'PLA', videoId: 'dead' }];

      const results = await executeActions(actions, apiClient, null, { log: vi.fn() });

      expect(results[0]).toMatchObject({ success: true, skipped: true, unavailable: true });
      expect(apiClient.isVideoPlayable).toHaveBeenCalledWith('dead');
      expect(summarizeResults(results)).toMatchObject({ total: 1, succeeded: 0, skipped: 1, failed: 0 });
    });

    it('classifies only the unplayable video as skipped when a batch fails', async () => {
      const apiClient = makeClient();
      apiClient.addTracks.mockImplementation(async (playlistId, videoIds) => {
        if (videoIds.length > 1) throw new Error('HTTP error! status: 400');
        if (videoIds[0] === 'dead') throw new Error('HTTP error! status: 400');
        return { added: 1, skipped: [], unavailable: [] };
      });
      apiClient.isVideoPlayable = vi.fn().mockImplementation(async (id) => id !== 'dead');
      const actions = [
        { type: 'add', playlistId: 'PLA', videoId: 'ok1' },
        { type: 'add', playlistId: 'PLA', videoId: 'dead' }
      ];

      const results = await executeActions(actions, apiClient, null, { log: vi.fn() });

      expect(results[0]).toMatchObject({ success: true });
      expect(results[1]).toMatchObject({ success: true, skipped: true, unavailable: true });
      expect(apiClient.addTracks).toHaveBeenCalledTimes(2);
    });

    it('marks adds reported as unavailable by the api client as skipped', async () => {
      const apiClient = makeClient();
      apiClient.addTracks.mockResolvedValue({ added: 1, skipped: [], unavailable: ['dead'] });
      const actions = [
        { type: 'add', playlistId: 'PLA', videoId: 'ok1' },
        { type: 'add', playlistId: 'PLA', videoId: 'dead' }
      ];

      const results = await executeActions(actions, apiClient, null, { log: vi.fn() }, { simulate: true });

      expect(results[0]).toMatchObject({ success: true, simulated: true });
      expect(results[1]).toMatchObject({ success: true, skipped: true, unavailable: true, simulated: true });
    });

    it('handles empty action lists', async () => {
      const onProgress = vi.fn();
      const results = await executeActions([], makeClient(), onProgress, { log: vi.fn() });
      expect(results).toEqual([]);
      expect(onProgress).not.toHaveBeenCalled();
    });
  });
});
