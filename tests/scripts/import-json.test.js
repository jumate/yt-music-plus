import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '../../scripts/bridge.js';
import { CONSTANTS } from '../../utils/constants.js';
import fs from 'fs';
import path from 'path';

const popupHtml = fs.readFileSync(path.resolve(__dirname, '../../html/in-site-popup.html'), 'utf8');

const VALID_JSON = JSON.stringify({
  version: 1,
  playlists: [{
    name: 'P1',
    playlist_id: 'PL1',
    add: [{ video_id: 'a1', title: 'A', artist: 'X', approved: true }],
    remove: [{ video_id: 'r1', title: 'R', artist: 'Y', approved: true }],
    warnings: []
  }]
});

const byId = (id) => document.getElementById(id);
const isHidden = (id) => byId(id).classList.contains(CONSTANTS.UI.CLASSES.HIDDEN);

describe('Import JSON screen (bridge + bridge-ui)', () => {
  let bridge;

  beforeEach(() => {
    document.body.innerHTML = `<div id="yt-music-plus-popup" class="yt-music-plus-root">${popupHtml}</div>`;
    const instance = window.bridgeInstance;
    const bridgeProto = Object.getPrototypeOf(instance);
    const uiProto = Object.getPrototypeOf(instance.ui);

    bridge = Object.create(bridgeProto);
    bridge.ui = Object.create(uiProto);
    bridge.ui.bridge = bridge;
    bridge.ui.renderVersion = 0;
    bridge.ui.rowMap = new Map();
    bridge.ytMusicAPI = {
      removeTracksByVideoIds: vi.fn(),
      addTracks: vi.fn(),
      getPlaylistItems: vi.fn()
    };
    bridge.pendingImportJson = null;
    bridge.isImportingJson = false;
    bridge.disableReload = vi.fn();
    bridge.enableReload = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const selectFile = async (content, name = 'cambios_youtube.json') => {
    const input = byId(CONSTANTS.UI.BUTTON_IDS.IMPORT_JSON_FILE_INPUT);
    Object.defineProperty(input, 'files', {
      configurable: true,
      value: [{ name, text: () => Promise.resolve(content) }]
    });
    await bridge.handleImportJsonFileSelected({ target: input });
  };

  it('shows the import screen and hides the other screens', () => {
    bridge.showImportJsonScreen();

    expect(isHidden(CONSTANTS.UI.ELEMENT_IDS.IMPORT_JSON_SCREEN)).toBe(false);
    expect(isHidden(CONSTANTS.UI.ELEMENT_IDS.PLAYLIST_SELECTION_SCREEN)).toBe(true);
    expect(isHidden(CONSTANTS.UI.ELEMENT_IDS.PLAYLIST_DETAILS_SCREEN)).toBe(true);
    expect(byId(CONSTANTS.UI.ELEMENT_IDS.POPUP_TITLE).textContent).toBe('Importar JSON Cambios');
  });

  it('returns to the playlist selection screen when going back', () => {
    bridge.showImportJsonScreen();
    bridge.hideImportJsonScreen();

    expect(isHidden(CONSTANTS.UI.ELEMENT_IDS.IMPORT_JSON_SCREEN)).toBe(true);
    expect(isHidden(CONSTANTS.UI.ELEMENT_IDS.PLAYLIST_SELECTION_SCREEN)).toBe(false);
  });

  it('shows a visible success message when a valid JSON is loaded', async () => {
    await selectFile(VALID_JSON);

    const status = byId(CONSTANTS.UI.ELEMENT_IDS.IMPORT_JSON_FILE_STATUS);
    expect(status.className).toContain('success');
    expect(status.textContent).toContain('JSON cargado correctamente');
    expect(status.textContent).toContain('1 playlist(s)');
    expect(status.textContent).toContain('2 acciones');
    expect(status.textContent).toContain('1 borrar');
    expect(status.textContent).toContain('1 añadir');
    expect(byId(CONSTANTS.UI.BUTTON_IDS.IMPORT_JSON_APPLY).disabled).toBe(false);
    expect(byId(CONSTANTS.UI.ELEMENT_IDS.IMPORT_JSON_FILE_NAME).textContent).toBe('cambios_youtube.json');
    expect(bridge.pendingImportJson).not.toBeNull();
  });

  it('shows an error message and keeps the button disabled for invalid JSON', async () => {
    await selectFile('{invalid json');

    const status = byId(CONSTANTS.UI.ELEMENT_IDS.IMPORT_JSON_FILE_STATUS);
    expect(status.className).toContain('error');
    expect(status.textContent).toContain('JSON no válido');
    expect(byId(CONSTANTS.UI.BUTTON_IDS.IMPORT_JSON_APPLY).disabled).toBe(true);
    expect(bridge.pendingImportJson).toBeNull();
  });

  it('reports when the JSON has no approved actions', async () => {
    await selectFile(JSON.stringify({
      version: 1,
      playlists: [{ playlist_id: 'PL1', add: [{ video_id: 'x', approved: false }], remove: [] }]
    }));

    const status = byId(CONSTANTS.UI.ELEMENT_IDS.IMPORT_JSON_FILE_STATUS);
    expect(status.textContent).toContain('no contiene acciones aprobadas');
    expect(byId(CONSTANTS.UI.BUTTON_IDS.IMPORT_JSON_APPLY).disabled).toBe(true);
  });

  it('applies in simulation mode without enabling reload protection and shows the simulation summary', async () => {
    bridge.importChanges = vi.fn().mockResolvedValue([
      { success: true, simulated: true, action: { type: 'remove', playlistId: 'PL1', videoId: 'r1' } },
      { success: true, skipped: true, simulated: true, action: { type: 'add', playlistId: 'PL1', videoId: 'a1', title: 'A' } },
      { success: false, simulated: true, action: { type: 'add', playlistId: 'PL1', videoId: 'a2', title: 'X' }, error: 'boom' }
    ]);
    await selectFile(VALID_JSON);
    byId(CONSTANTS.UI.ELEMENT_IDS.IMPORT_JSON_SIMULATE).checked = true;

    await bridge.applyImportJson();

    expect(bridge.importChanges).toHaveBeenCalledWith(VALID_JSON, { simulate: true });
    const summaryText = byId(CONSTANTS.UI.ELEMENT_IDS.IMPORT_JSON_SUMMARY_TEXT).textContent;
    expect(summaryText).toContain('Simulación (sin aplicar cambios)');
    expect(summaryText).toContain('1 ok');
    expect(summaryText).toContain('1 omitidas');
    expect(summaryText).toContain('1 fallidas');
    expect(summaryText).toContain('de 3');
    const listText = byId(CONSTANTS.UI.ELEMENT_IDS.IMPORT_JSON_FAILURES_LIST).textContent;
    expect(listText).toContain('BORRAR r1 en PL1');
    expect(listText).toContain('OMITIR AÑADIR A (a1) en PL1 (ya existe en la playlist)');
    expect(listText).toContain('FALLÓ AÑADIR X (a2) en PL1: boom');
    expect(isHidden(CONSTANTS.UI.ELEMENT_IDS.IMPORT_JSON_SUMMARY)).toBe(false);
    expect(bridge.disableReload).not.toHaveBeenCalled();
    expect(byId(CONSTANTS.UI.BUTTON_IDS.IMPORT_JSON_APPLY).disabled).toBe(false);
  });

  it('applies for real with reload protection and shows the completed summary', async () => {
    bridge.importChanges = vi.fn().mockResolvedValue([
      { success: true, action: { type: 'add', playlistId: 'PL1', videoId: 'a1' } }
    ]);
    await selectFile(VALID_JSON);

    await bridge.applyImportJson();

    expect(bridge.importChanges).toHaveBeenCalledWith(VALID_JSON, { simulate: false });
    expect(bridge.disableReload).toHaveBeenCalled();
    expect(bridge.enableReload).toHaveBeenCalled();
    expect(byId(CONSTANTS.UI.ELEMENT_IDS.IMPORT_JSON_SUMMARY_TEXT).textContent)
      .toContain('Importación completada');
  });

  it('importChanges passes dryRun when simulating and does not post the IMPORT_LOG message', async () => {
    bridge.ytMusicAPI.removeTracksByVideoIds.mockResolvedValue({ removed: 1, skipped: [] });
    bridge.ytMusicAPI.addTracks.mockResolvedValue({ added: 1, skipped: [] });
    const postSpy = vi.spyOn(window, 'postMessage').mockImplementation(() => {});

    const results = await bridge.importChanges(VALID_JSON, { simulate: true });

    expect(bridge.ytMusicAPI.removeTracksByVideoIds).toHaveBeenCalledWith('PL1', ['r1'], { dryRun: true });
    expect(bridge.ytMusicAPI.addTracks).toHaveBeenCalledWith('PL1', ['a1'], { dryRun: true });
    expect(results.every((r) => r.simulated)).toBe(true);
    expect(postSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: CONSTANTS.MESSAGE_TYPES.IMPORT_LOG }), '*'
    );
  });

  it('importChanges applies for real and posts the IMPORT_LOG message', async () => {
    bridge.ytMusicAPI.removeTracksByVideoIds.mockResolvedValue({ removed: 1, skipped: [] });
    bridge.ytMusicAPI.addTracks.mockResolvedValue({ added: 1, skipped: [] });
    const postSpy = vi.spyOn(window, 'postMessage').mockImplementation(() => {});

    const results = await bridge.importChanges(VALID_JSON);

    expect(bridge.ytMusicAPI.removeTracksByVideoIds).toHaveBeenCalledWith('PL1', ['r1'], { dryRun: false });
    expect(results.every((r) => r.success)).toBe(true);
    expect(postSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: CONSTANTS.MESSAGE_TYPES.IMPORT_LOG, results }),
      '*'
    );
  });
});
