import { describe, it, expect, vi, beforeEach } from 'vitest';
import { parseChangesJson, executeActions } from '../../scripts/change-importer.js';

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
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const actions = parseChangesJson(buildJson());

      expect(actions).toEqual([
        { type: 'remove', playlistId: 'PLA', videoId: 'rem1', title: 'Old A', artist: 'Artist A' },
        { type: 'add', playlistId: 'PLA', videoId: 'add1', title: 'Song A', artist: 'Artist A' }
      ]);
      expect(console.warn).toHaveBeenCalledWith('[Import] duplicate found');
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

  describe('executeActions', () => {
    it('runs add and remove actions sequentially and reports progress', async () => {
      const apiClient = {
        addTracks: vi.fn().mockResolvedValue(true),
        removeTracksByVideoIds: vi.fn().mockResolvedValue(true)
      };
      const onProgress = vi.fn();
      const actions = [
        { type: 'remove', playlistId: 'PLA', videoId: 'rem1' },
        { type: 'add', playlistId: 'PLA', videoId: 'add1' }
      ];

      const results = await executeActions(actions, apiClient, onProgress);

      expect(apiClient.removeTracksByVideoIds).toHaveBeenCalledWith('PLA', ['rem1']);
      expect(apiClient.addTracks).toHaveBeenCalledWith('PLA', ['add1']);
      expect(results).toEqual([
        { success: true, action: actions[0], response: true },
        { success: true, action: actions[1], response: true }
      ]);
      expect(onProgress).toHaveBeenNthCalledWith(1, 1, 2);
      expect(onProgress).toHaveBeenNthCalledWith(2, 2, 2);
    });

    it('continues after an action fails and records the error', async () => {
      const apiClient = {
        addTracks: vi.fn().mockResolvedValue(true),
        removeTracksByVideoIds: vi.fn().mockRejectedValue(new Error('remove failed'))
      };
      const actions = [
        { type: 'remove', playlistId: 'PLA', videoId: 'rem1' },
        { type: 'add', playlistId: 'PLA', videoId: 'add1' }
      ];

      const results = await executeActions(actions, apiClient);

      expect(results).toHaveLength(2);
      expect(results[0]).toEqual({ success: false, action: actions[0], error: 'remove failed' });
      expect(results[1]).toEqual({ success: true, action: actions[1], response: true });
    });

    it('records an error for unknown action types', async () => {
      const apiClient = {
        addTracks: vi.fn(),
        removeTracksByVideoIds: vi.fn()
      };
      const action = { type: 'unknown', playlistId: 'PLA', videoId: 'x' };

      const results = await executeActions([action], apiClient);

      expect(results[0].success).toBe(false);
      expect(results[0].error).toContain('Unknown action type');
    });

    it('handles empty action lists', async () => {
      const onProgress = vi.fn();
      const results = await executeActions([], { addTracks: vi.fn(), removeTracksByVideoIds: vi.fn() }, onProgress);
      expect(results).toEqual([]);
      expect(onProgress).not.toHaveBeenCalled();
    });
  });
});
