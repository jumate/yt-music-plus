import { UIHelper, MediaGridRow, PlaylistCard } from '../utils/ui-helper.js';
import { BrowserUtils } from '../utils/utils.js';
import { CONSTANTS } from '../utils/constants.js';
import { summarizeResults } from './change-importer.js';

/**
 * BridgeUI - Handles all DOM interactions for the Bridge script within the page context
 */
export class BridgeUI {
  constructor(bridge) {
    this.bridge = bridge;
    this.rowMap = new Map();
    this.renderVersion = 0;
    this.initTargetModalButtons();
    this.initTokenModalButtons();
    this.setVersion();
  }

  /**
   * Sets the version number in the UI
   * @param {string} version - Version string
   */
  setVersion(version) {
    const versionEl = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.VERSION);
    if (versionEl) {
      const ver = version || this.bridge.version || CONSTANTS.VERSION;
      if (ver) {
        versionEl.textContent = `v${ver}`;
      }
    }
  }

  /**
   * Initializes buttons for the target selection modal
   */
  initTargetModalButtons() {
    const attach = (id, handler) => {
      const btn = document.getElementById(id);
      if (btn && !btn.dataset.initialized) {
        btn.dataset.initialized = 'true';
        btn.addEventListener('click', handler);
      }
    };

    attach(CONSTANTS.UI.BUTTON_IDS.CLOSE_TARGET_MODAL, () => this.bridge.cancelTargetSelection());
    attach(CONSTANTS.UI.BUTTON_IDS.CANCEL_TARGET_MODAL, () => this.bridge.cancelTargetSelection());
    attach(CONSTANTS.UI.BUTTON_IDS.REFRESH_TARGET_PLAYLISTS, () => this.bridge.initPlaylistFetching(true, true, true));
    attach(CONSTANTS.UI.BUTTON_IDS.LOAD_ALL_TARGET_PLAYLISTS, () => this.bridge.initPlaylistFetching(true, false, true));
  }

  /**
   * Initializes buttons for the token expired modal
   */
  initTokenModalButtons() {
    const attach = (id, handler) => {
      const btn = document.getElementById(id);
      if (btn && !btn.dataset.initialized) {
        btn.dataset.initialized = 'true';
        btn.addEventListener('click', handler);
      }
    };

    attach(CONSTANTS.UI.BUTTON_IDS.FETCH_TOKEN, () => this.bridge.attemptTokenRefresh());
    attach(CONSTANTS.UI.BUTTON_IDS.CANCEL_TOKEN_MODAL, () => this.bridge.cancelTokenRefresh());
    attach(CONSTANTS.UI.BUTTON_IDS.CLOSE_TOKEN_MODAL, () => this.bridge.cancelTokenRefresh());
  }

  /**
   * Sets progress text in the UI
   * @param {string} text - Progress text
   */
  setProgressText(text) {
    const el = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.PROGRESS_TEXT);
    if (el) {
      el.textContent = text;
      el.classList.toggle(CONSTANTS.UI.CLASSES.HIDDEN, !text);
      
      const footer = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.SELECTION_FOOTER);
      if (footer && text) {
        footer.classList.remove(CONSTANTS.UI.CLASSES.HIDDEN);
      }
    }
  }

  /**
   * Clears the playlist items container
   */
  clearPlaylistItemsContainer() {
    this.renderVersion++;
    this.rowMap.clear();
    const container = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.ITEMS_GRID_CONTAINER);
    if (container) {
      container.replaceChildren();
    }
    const wrapper = document.querySelector(`.${CONSTANTS.UI.CLASSES.ITEMS_GRID_WRAPPER}`);
    if (wrapper) {
      wrapper.classList.remove(CONSTANTS.UI.CLASSES.LIST_ONLY_MODE);
      wrapper.classList.remove(CONSTANTS.UI.CLASSES.DUPLICATE_TRACK_MODE);
    }
  }

  /**
   * Clears the active state from all playlist action buttons
   */
  clearActiveButtons() {
    document.querySelectorAll(CONSTANTS.UI.SELECTORS.ACTIVE_ACTION_BUTTON).forEach(btn => {
      btn.classList.remove(CONSTANTS.UI.CLASSES.ACTIVE);
    });
  }

  /**
   * Checks if any playlist action button is currently active
   * @returns {boolean} True if a button is active
   */
  hasActiveActionButton() {
    return !!document.querySelector(CONSTANTS.UI.SELECTORS.ACTIVE_ACTION_BUTTON);
  }

  /**
   * Sets the active button in the playlist action buttons section
   * @param {string} buttonId - ID of the button to set as active
   */
  setActiveButton(buttonId) {
    // First clear any existing active buttons in this section
    this.clearActiveButtons();

    // Set the new button as active
    const btn = document.getElementById(buttonId);
    if (btn) {
      btn.classList.add(CONSTANTS.UI.CLASSES.ACTIVE);
    }
  }

  /**
   * Creates a grid row element for a media item
   * @private
   */
  #createRowElement(item, baseUrl, index, groupInfo = null) {
    const { originalMedia, replacementMedia } = this.bridge._createMediaObjects(item, baseUrl);

    // Use group-scoped index if available
    const displayIndex = groupInfo ? groupInfo.indexInGroup + 1 : index;
    const gridRow = MediaGridRow.render(originalMedia, replacementMedia, displayIndex, this.bridge.playerHandler);
    
    if (groupInfo) {
      this.#applyDuplicateGroupStyling(gridRow, groupInfo);
      
      if (groupInfo.isStart) {
        // Add "Ignore Group" button to the first row of a duplicate group
        const replacementCol = gridRow.querySelector(`.${CONSTANTS.UI.CLASSES.GRID_COL_REPLACEMENT}`);
        if (replacementCol) {
          const template = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.IGNORE_GROUP_BTN_TEMPLATE);
          if (template) {
            const ignoreBtn = template.content.cloneNode(true).firstElementChild;
            ignoreBtn.addEventListener('click', () => {
              const groupIndex = groupInfo.groupIndex;
              const allGroupRows = document.querySelectorAll(`.${CONSTANTS.UI.CLASSES.GRID_ROW}[data-group-index="${groupIndex}"]`);
              
              // Remove all rows in the group from rowMap and DOM
              allGroupRows.forEach(row => {
                const rowIndex = parseInt(row.dataset.serialNumber);
                this.rowMap.delete(rowIndex);
                row.remove();
              });
              
              UIHelper.updateCheckAllCheckbox();
            });
            replacementCol.appendChild(ignoreBtn);
          }
        }
      }
    }

    return gridRow;
  }

  /**
   * Adds an item row to the display
   */
  addItem(item, baseUrl, index, groupInfo = null) {
    const gridRow = this.#createRowElement(item, baseUrl, index, groupInfo);
    document.getElementById(CONSTANTS.UI.ELEMENT_IDS.ITEMS_GRID_CONTAINER)?.appendChild(gridRow);
    this.rowMap.set(index, gridRow);
    return gridRow;
  }

  /**
   * Adds multiple items to the display in chunks for better performance
   * @async
   */
  async addItems(items, baseUrl, startIndex = 1, chunkSize = CONSTANTS.UI.GRID_CHUNK_SIZE) {
    const container = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.ITEMS_GRID_CONTAINER);
    if (!container) return;

    const currentVersion = this.renderVersion;

    for (let i = 0; i < items.length; i += chunkSize) {
      // Check if a new render task has started
      if (this.renderVersion !== currentVersion) {
        return;
      }

      const chunk = items.slice(i, i + chunkSize);
      const fragment = document.createDocumentFragment();
      
      chunk.forEach((item, index) => {
        const globalIndex = startIndex + i + index;
        const gridRow = this.#createRowElement(item, baseUrl, globalIndex);
        fragment.appendChild(gridRow);
        this.rowMap.set(globalIndex, gridRow);
      });
      
      if (this.renderVersion !== currentVersion) {
        return;
      }

      container.appendChild(fragment);
      
      // Yield to main thread for responsiveness
      if (i + chunkSize < items.length) {
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    }
    
    // Final check before finishing
    if (this.renderVersion === currentVersion) {
      UIHelper.updateCheckAllCheckbox();
    }
  }

  /**
   * Updates an existing item row
   */
  updateItemRow(item, baseUrl, index, groupInfo = null) {
    const oldRow = this.rowMap.get(index);
    if (oldRow) {
      const oldCheckbox = oldRow.querySelector(`.${CONSTANTS.UI.CLASSES.ITEM_CHECKBOX}`);
      const userInteracted = oldCheckbox?.dataset.userInteracted === 'true';
      const wasChecked = oldCheckbox ? oldCheckbox.checked : false;

      const { originalMedia, replacementMedia } = this.bridge._createMediaObjects(item, baseUrl);
      const newRow = MediaGridRow.render(originalMedia, replacementMedia, index, this.bridge.playerHandler);
      
      if (groupInfo) {
        this.#applyDuplicateGroupStyling(newRow, groupInfo);
      }

      const newCheckbox = newRow.querySelector(`.${CONSTANTS.UI.CLASSES.ITEM_CHECKBOX}`);
      if (newCheckbox && oldCheckbox && userInteracted) {
        newCheckbox.checked = wasChecked;
        newCheckbox.dataset.userInteracted = 'true';
      }

      const searchInput = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.SEARCH_INPUT);
      if (searchInput && searchInput.value) {
        const normalizedQuery = searchInput.value.toLowerCase().trim();
        const searchString = newRow.dataset.searchString || '';
        newRow.classList.toggle(CONSTANTS.UI.CLASSES.HIDDEN, !searchString.includes(normalizedQuery));
      }
      oldRow.parentNode?.replaceChild(newRow, oldRow);
      this.rowMap.set(index, newRow);
    }
  }

  /**
   * Applies duplicate group styling to a row
   * @private
   */
  #applyDuplicateGroupStyling(gridRow, groupInfo) {
    if (groupInfo.isStart) {
      gridRow.classList.add(CONSTANTS.UI.CLASSES.DUPLICATE_GROUP_START);
    }
    
    const isAltGroup = groupInfo.groupIndex % 2 !== 0;
    const groupClass = isAltGroup ? CONSTANTS.UI.CLASSES.ALT_DUPLICATE_GROUP_ROW : CONSTANTS.UI.CLASSES.DUPLICATE_GROUP_ROW;
    gridRow.classList.add(groupClass);
    gridRow.dataset.groupIndex = groupInfo.groupIndex;
  }

  /**
   * Toggles search progress indicators
   */
  toggleSearchProgress(show, isSearch = false) {
    if (show) {
      const activeEl = document.activeElement;
      if (activeEl && activeEl !== document.body && activeEl.id) {
        this._lastFocusedButtonId = activeEl.id;
      }
    }

    const loadingOverlay = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.SEARCH_PROGRESS);
    if (loadingOverlay) {
      loadingOverlay.classList.toggle(CONSTANTS.UI.CLASSES.HIDDEN, !show);
    }

    const cancelBtn = document.getElementById(CONSTANTS.UI.BUTTON_IDS.CANCEL_SEARCH);
    if (cancelBtn) {
      cancelBtn.classList.toggle(CONSTANTS.UI.CLASSES.HIDDEN, !(show && isSearch));
    }

    // Disable/enable buttons during search
    const buttonIds = [
      CONSTANTS.UI.BUTTON_IDS.FIND_UNAVAILABLE,
      CONSTANTS.UI.BUTTON_IDS.FIND_VIDEO_TRACKS,
      CONSTANTS.UI.BUTTON_IDS.FIND_DUPLICATE_TRACKS,
      CONSTANTS.UI.BUTTON_IDS.REPLACE_SELECTED,
      CONSTANTS.UI.BUTTON_IDS.ADD_SELECTED,
      CONSTANTS.UI.BUTTON_IDS.REMOVE_SELECTED,
      CONSTANTS.UI.BUTTON_IDS.MOVE_SELECTED,
      CONSTANTS.UI.BUTTON_IDS.COPY_SELECTED,
      CONSTANTS.UI.BUTTON_IDS.KEEP_ONLY_SELECTED,
      CONSTANTS.UI.BUTTON_IDS.BACK_BUTTON,
      CONSTANTS.UI.BUTTON_IDS.IMPORT_FROM_FOLDER,
      CONSTANTS.UI.BUTTON_IDS.IMPORT_FROM_FILE,
      CONSTANTS.UI.BUTTON_IDS.FIND_LOCAL_REPLACEMENTS,
      CONSTANTS.UI.BUTTON_IDS.LIST_ALL_TRACKS
    ];

    buttonIds.forEach(id => {
      const btn = document.getElementById(id);
      if (btn) btn.disabled = show;
    });

    if (!show) {
      const targetId = this._lastFocusedButtonId || document.querySelector(CONSTANTS.UI.SELECTORS.ACTIVE_ACTION_BUTTON)?.id;
      if (targetId) {
        const targetBtn = document.getElementById(targetId);
        if (targetBtn && !targetBtn.disabled && !targetBtn.classList.contains(CONSTANTS.UI.CLASSES.HIDDEN)) {
          targetBtn.focus();
        }
      }
      this._lastFocusedButtonId = null;
    }

    UIHelper.updateCheckAllCheckbox();
  }

  /**
   * Toggles the visibility of the target selection modal
   * @param {boolean} isVisible - Whether the target modal is visible
   */
  setTargetModalVisibility(isVisible) {
    const modal = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.TARGET_PLAYLIST_MODAL);
    if (modal) {
      modal.classList.toggle(CONSTANTS.UI.CLASSES.HIDDEN, !isVisible);
      if (isVisible) {
        this.initTargetModalButtons();
        // Set focus to first focusable element in the modal
        requestAnimationFrame(() => {
          this._setupModalFocus(modal);
        });
      } else {
        // Restore focus to the trigger button when modal closes
        document.getElementById(CONSTANTS.UI.BUTTON_IDS.SELECT_TARGET_PLAYLIST)?.focus();
      }
    }
  }

  /**
   * Toggles the visibility of the token expired modal
   * @param {boolean} isVisible - Whether the token expired modal is visible
   */
  setTokenExpiredModalVisibility(isVisible) {
    const modal = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.TOKEN_EXPIRED_MODAL);
    if (modal) {
      modal.classList.toggle(CONSTANTS.UI.CLASSES.HIDDEN, !isVisible);
      if (isVisible) {
        this.initTokenModalButtons();
        // Set focus to first focusable element in the modal
        requestAnimationFrame(() => {
          this._setupModalFocus(modal);
        });
      } else {
        // Restore focus to the trigger button when modal closes
        document.getElementById(CONSTANTS.UI.BUTTON_IDS.FIND_UNAVAILABLE)?.focus();
      }
    }
  }

  /**
   * Sets focus to the first focusable element in a modal
   * @param {HTMLElement} modal
   */
  _setupModalFocus(modal) {
    const focusable = modal.querySelector(
      'button:not([disabled]):not(.yt-music-plus-hidden), [tabindex="0"]:not(.yt-music-plus-hidden), input:not([disabled])'
    );
    if (focusable) focusable.focus();
  }

  /**
   * Checks if the token expired modal is currently visible
   * @returns {boolean}
   */
  isTokenExpiredModalVisible() {
    const modal = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.TOKEN_EXPIRED_MODAL);
    return modal ? !modal.classList.contains(CONSTANTS.UI.CLASSES.HIDDEN) : false;
  }

  /**
   * Displays playlists in the target selection modal grid
   * @param {Array} playlistsCache - Array of playlists to display
   * @param {Array} [fullCache] - Full array of all playlists for counts
   */
  displayTargetPlaylists(playlistsCache, fullCache) {
    const grid = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.TARGET_PLAYLISTS_GRID);
    if (!grid) return;

    grid.replaceChildren();
    this.updatePlaylistCounts(fullCache || playlistsCache);

    playlistsCache.forEach((playlist) => {
      const card = PlaylistCard.render(playlist);
      card.addEventListener('click', () => {
        this.bridge.onTargetPlaylistSelected(playlist);
      });
      grid.appendChild(card);
    });
  }

  /**
   * Toggles the visibility of the playlist selection screen vs details screen
   * @param {boolean} isInitialSelection - Whether the initial selection screen should be visible
   */
  setPlaylistScreenVisibility(isInitialSelection) {
    if (isInitialSelection) {
      this.clearPlaylistItemsContainer();
    }

    const importScreen = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.IMPORT_JSON_SCREEN);
    if (importScreen) importScreen.classList.add(CONSTANTS.UI.CLASSES.HIDDEN);

    const detailsScreen = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.PLAYLIST_DETAILS_SCREEN);
    if (detailsScreen) detailsScreen.classList.toggle(CONSTANTS.UI.CLASSES.HIDDEN, isInitialSelection);

    const selectionScreen = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.PLAYLIST_SELECTION_SCREEN);
    if (selectionScreen) selectionScreen.classList.toggle(CONSTANTS.UI.CLASSES.HIDDEN, !isInitialSelection);

    this.updateFooterVisibility(isInitialSelection);
  }

  /**
   * Toggles the visibility of the Import JSON Changes screen
   * @param {boolean} isVisible - Whether the import screen should be visible
   */
  setImportJsonScreenVisibility(isVisible) {
    const { ELEMENT_IDS, BUTTON_IDS, CLASSES } = CONSTANTS.UI;
    const importScreen = document.getElementById(ELEMENT_IDS.IMPORT_JSON_SCREEN);
    const selectionScreen = document.getElementById(ELEMENT_IDS.PLAYLIST_SELECTION_SCREEN);
    const detailsScreen = document.getElementById(ELEMENT_IDS.PLAYLIST_DETAILS_SCREEN);

    if (importScreen) importScreen.classList.toggle(CLASSES.HIDDEN, !isVisible);

    if (isVisible) {
      if (selectionScreen) selectionScreen.classList.add(CLASSES.HIDDEN);
      if (detailsScreen) detailsScreen.classList.add(CLASSES.HIDDEN);
      document.getElementById(ELEMENT_IDS.PLAYLIST_SELECTION_ACTIONS)?.classList.add(CLASSES.HIDDEN);
      document.getElementById(ELEMENT_IDS.PLAYLIST_COUNTS)?.classList.add(CLASSES.HIDDEN);
      document.getElementById(ELEMENT_IDS.SELECTION_COUNT)?.classList.add(CLASSES.HIDDEN);
      document.getElementById(ELEMENT_IDS.PROGRESS_TEXT)?.classList.add(CLASSES.HIDDEN);
      document.getElementById(ELEMENT_IDS.SEARCH_PROGRESS)?.classList.add(CLASSES.HIDDEN);
      document.getElementById(BUTTON_IDS.CANCEL_SEARCH)?.classList.add(CLASSES.HIDDEN);
    }
  }

  /**
   * Resets the Import JSON screen to its initial state
   */
  resetImportJsonScreen() {
    const { ELEMENT_IDS, BUTTON_IDS } = CONSTANTS.UI;
    this.setImportJsonFileName('Ningún archivo seleccionado');
    const fileInput = document.getElementById(BUTTON_IDS.IMPORT_JSON_FILE_INPUT);
    if (fileInput) fileInput.value = '';
    const simulate = document.getElementById(ELEMENT_IDS.IMPORT_JSON_SIMULATE);
    if (simulate) simulate.checked = false;
    this.setImportJsonFileStatus('', 'hidden');
    this.setImportJsonApplyEnabled(false);
    this.resetImportJsonProgress();
    this.resetImportJsonSummary();
  }

  /**
   * Sets the selected file name text
   * @param {string} name - File name
   */
  setImportJsonFileName(name) {
    const el = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.IMPORT_JSON_FILE_NAME);
    if (el) el.textContent = name || 'Ningún archivo seleccionado';
  }

  /**
   * Shows or hides the JSON file load status message
   * @param {string} message - Status message
   * @param {string} [type] - 'success', 'error' or 'hidden'
   */
  setImportJsonFileStatus(message, type = 'success') {
    const el = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.IMPORT_JSON_FILE_STATUS);
    if (!el) return;
    if (!message || type === 'hidden') {
      el.textContent = '';
      el.className = `yt-music-plus-import-json-status ${CONSTANTS.UI.CLASSES.HIDDEN}`;
      return;
    }
    el.textContent = message;
    el.className = `yt-music-plus-import-json-status ${type}`;
  }

  /**
   * Enables or disables the "Importar cambios" button
   * @param {boolean} enabled - Whether the button is enabled
   */
  setImportJsonApplyEnabled(enabled) {
    const btn = document.getElementById(CONSTANTS.UI.BUTTON_IDS.IMPORT_JSON_APPLY);
    if (btn) btn.disabled = !enabled;
  }

  /**
   * Returns whether simulation mode is checked
   * @returns {boolean}
   */
  isImportJsonSimulateChecked() {
    return !!document.getElementById(CONSTANTS.UI.ELEMENT_IDS.IMPORT_JSON_SIMULATE)?.checked;
  }

  /**
   * Updates the import progress bar
   * @param {number} done - Completed actions
   * @param {number} total - Total actions
   */
  updateImportJsonProgress(done, total) {
    const el = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.IMPORT_JSON_PROGRESS);
    if (!el) return;
    el.classList.remove(CONSTANTS.UI.CLASSES.HIDDEN);
    el.max = total || 1;
    el.value = done;
  }

  /**
   * Resets and hides the import progress bar
   */
  resetImportJsonProgress() {
    const el = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.IMPORT_JSON_PROGRESS);
    if (!el) return;
    el.max = 100;
    el.value = 0;
    el.classList.add(CONSTANTS.UI.CLASSES.HIDDEN);
  }

  /**
   * Resets and hides the import summary panel
   */
  resetImportJsonSummary() {
    const summary = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.IMPORT_JSON_SUMMARY);
    if (summary) {
      summary.className = `yt-music-plus-import-json-summary ${CONSTANTS.UI.CLASSES.HIDDEN}`;
    }
    const text = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.IMPORT_JSON_SUMMARY_TEXT);
    if (text) text.textContent = '';
    this.displayImportJsonFailures([]);
  }

  /**
   * Displays the import results summary and failure list
   * @param {Array<Object>} results - Per-action results
   * @param {boolean} [simulate] - Whether the results come from a simulation
   */
  displayImportJsonResults(results, simulate = false) {
    const summary = summarizeResults(results);
    const type = summary.failed === 0
      ? 'success'
      : (summary.succeeded + summary.skipped === 0 ? 'error' : 'info');
    const parts = [`${summary.succeeded} ok`, `${summary.skipped} omitidas`, `${summary.failed} fallidas`];
    const prefix = simulate ? 'Simulación (sin aplicar cambios)' : 'Importación completada';
    this.showImportJsonSummary(`${prefix}: ${parts.join(', ')} de ${summary.total}.`, type);

    if (simulate) {
      this.displayImportJsonSimulationActions(results);
    } else {
      this.displayImportJsonFailures(summary.failures);
    }
  }

  /**
   * Lists every action that would be performed in simulation mode
   * @param {Array<Object>} results - Per-action simulated results
   */
  displayImportJsonSimulationActions(results) {
    const list = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.IMPORT_JSON_FAILURES_LIST);
    if (!list) return;
    list.textContent = '';

    const items = Array.isArray(results) ? results : [];
    if (items.length === 0) {
      list.classList.add(CONSTANTS.UI.CLASSES.HIDDEN);
      return;
    }

    const template = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.IMPORT_JSON_FAILURE_TEMPLATE);
    for (const result of items) {
      const action = result.action || {};
      const isRemove = action.type === CONSTANTS.IMPORT.ACTIONS.REMOVE;
      const name = action.title ? `${action.title} (${action.videoId || '?'})` : (action.videoId || '?');
      let line;

      if (!result.success) {
        line = `FALLÓ ${isRemove ? 'BORRAR' : 'AÑADIR'} ${name} en ${action.playlistId || '?'}: ${result.error || 'unknown error'}`;
      } else if (result.skipped) {
        let reason = isRemove ? 'no está en la playlist' : 'ya existe en la playlist';
        if (result.unavailable) reason = 'vídeo no disponible';
        line = `OMITIR ${isRemove ? 'BORRAR' : 'AÑADIR'} ${name} en ${action.playlistId || '?'} (${reason})`;
      } else {
        line = `${isRemove ? 'BORRAR' : 'AÑADIR'} ${name} en ${action.playlistId || '?'}`;
      }

      const item = template?.content?.firstElementChild?.cloneNode(true) || document.createElement('li');
      item.textContent = line;
      list.appendChild(item);
    }

    list.classList.remove(CONSTANTS.UI.CLASSES.HIDDEN);
  }

  /**
   * Shows the import summary with a status style
   * @param {string} message - Summary text
   * @param {string} [type] - Message type (success, error, info)
   */
  showImportJsonSummary(message, type = 'info') {
    const summary = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.IMPORT_JSON_SUMMARY);
    if (!summary) return;
    summary.className = `yt-music-plus-import-json-summary ${type}`;
    const text = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.IMPORT_JSON_SUMMARY_TEXT);
    if (text) text.textContent = message;
    this.displayImportJsonFailures([]);
  }

  /**
   * Renders the list of failed actions with their error messages
   * @param {Array<Object>} failures - Failed results
   */
  displayImportJsonFailures(failures) {
    const list = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.IMPORT_JSON_FAILURES_LIST);
    if (!list) return;
    list.textContent = '';

    if (!failures || failures.length === 0) {
      list.classList.add(CONSTANTS.UI.CLASSES.HIDDEN);
      return;
    }

    const template = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.IMPORT_JSON_FAILURE_TEMPLATE);
    for (const failure of failures) {
      const action = failure.action || {};
      const item = template?.content?.firstElementChild?.cloneNode(true) || document.createElement('li');
      const label = [action.type, action.title].filter(Boolean).join(' ');
      item.textContent = `${label || 'action'} (${action.videoId || '?'}) in ${action.playlistId || '?'}: ${failure.error || 'unknown error'}`;
      list.appendChild(item);
    }

    list.classList.remove(CONSTANTS.UI.CLASSES.HIDDEN);
  }

  /**
   * Updates footer elements visibility based on current view
   * @param {boolean} isSelectionView - Whether we are in playlist selection view
   */
  updateFooterVisibility(isSelectionView) {
    const selectionActions = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.PLAYLIST_SELECTION_ACTIONS);
    const playlistCounts = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.PLAYLIST_COUNTS);
    const selectionCount = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.SELECTION_COUNT);
    const progressText = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.PROGRESS_TEXT);
    const searchProgress = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.SEARCH_PROGRESS);
    const cancelSearchBtn = document.getElementById(CONSTANTS.UI.BUTTON_IDS.CANCEL_SEARCH);

    if (selectionActions) selectionActions.classList.toggle(CONSTANTS.UI.CLASSES.HIDDEN, !isSelectionView);
    if (playlistCounts) playlistCounts.classList.toggle(CONSTANTS.UI.CLASSES.HIDDEN, !isSelectionView);
    if (selectionCount) selectionCount.classList.toggle(CONSTANTS.UI.CLASSES.HIDDEN, isSelectionView);
    
    if (isSelectionView) {
      if (progressText) progressText.classList.add(CONSTANTS.UI.CLASSES.HIDDEN);
      if (searchProgress) searchProgress.classList.add(CONSTANTS.UI.CLASSES.HIDDEN);
      if (cancelSearchBtn) cancelSearchBtn.classList.add(CONSTANTS.UI.CLASSES.HIDDEN);
    }
  }

  /**
   * Toggles search progress for target selection modal
   */
  toggleTargetSearchProgress(show) {
    const indicator = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.TARGET_PLAYLISTS_LOADING);
    if (indicator) {
      indicator.classList.toggle(CONSTANTS.UI.CLASSES.HIDDEN, !show);
    }
  }

  /**
   * Updates playlist counts in the footer
   * @param {Array} playlists - Loaded playlists
   */
  updatePlaylistCounts(playlists = []) {
    const totalCountEl = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.TOTAL_PLAYLIST_COUNT);
    const editableCountEl = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.EDITABLE_PLAYLIST_COUNT);
    const countsContainer = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.PLAYLIST_COUNTS);

    if (totalCountEl && editableCountEl) {
      const total = playlists.length;
      const editable = playlists.filter(p => p.isEditable).length;

      totalCountEl.textContent = `${total} total`;
      editableCountEl.textContent = `${editable} editable`;
      
      if (countsContainer) {
        countsContainer.classList.remove(CONSTANTS.UI.CLASSES.HIDDEN);
      }
    }
  }

  /**
   * Sets the list-only mode for the grid
   * @param {boolean} isListOnly - Whether to enable list-only mode
   */
  setListOnlyMode(isListOnly) {
    document.querySelector(`.${CONSTANTS.UI.CLASSES.ITEMS_GRID_WRAPPER}`)?.classList.toggle(CONSTANTS.UI.CLASSES.LIST_ONLY_MODE, isListOnly);
    
    if (isListOnly) {
      this.updateActionButtonsVisibility({
        replace: false,
        add: false,
        remove: true,
        move: true
      });
    }
  }

  /**
   * Sets the duplicate track mode for the grid
   * @param {boolean} isDuplicateMode - Whether to enable duplicate mode
   */
  setDuplicateTrackMode(isDuplicateMode) {
    document.querySelector(`.${CONSTANTS.UI.CLASSES.ITEMS_GRID_WRAPPER}`)?.classList.toggle(CONSTANTS.UI.CLASSES.DUPLICATE_TRACK_MODE, isDuplicateMode);
    
    const header = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.GRID_HEADER_REPLACEMENT);
    if (header) {
      header.textContent = isDuplicateMode ? 'Ignore Group' : 'Replacement Media';
    }
  }

  /**
   * Updates the UI based on the specified view mode
   * @param {string} mode - One of CONSTANTS.UI.VIEW_MODES
   * @param {Object} playlist - The currently selected playlist
   */
  updateViewMode(mode, playlist) {
    // Always allow operations as if editable, even if YouTube Music reports otherwise
    const isEditable = true;
    const { VIEW_MODES, BUTTON_IDS, ELEMENT_IDS, CLASSES } = CONSTANTS.UI;

    // 1. Reset specific UI states
    this.setListOnlyMode(mode === VIEW_MODES.LIST_ALL);
    this.setDuplicateTrackMode(mode === VIEW_MODES.DUPLICATES);

    // 2. Define visibility mapping for buttons and other UI elements
    const visibilityMap = {
      [BUTTON_IDS.REPLACE_SELECTED]: mode === VIEW_MODES.SEARCH_RESULTS && isEditable,
      [BUTTON_IDS.ADD_SELECTED]: (mode === VIEW_MODES.SEARCH_RESULTS || mode === VIEW_MODES.IMPORT) && isEditable,
      [BUTTON_IDS.REMOVE_SELECTED]: (mode === VIEW_MODES.SEARCH_RESULTS || mode === VIEW_MODES.LIST_ALL) && isEditable,
      [BUTTON_IDS.MOVE_SELECTED]: mode === VIEW_MODES.LIST_ALL && isEditable,
      [BUTTON_IDS.COPY_SELECTED]: mode === VIEW_MODES.LIST_ALL && isEditable,
      [BUTTON_IDS.KEEP_ONLY_SELECTED]: mode === VIEW_MODES.DUPLICATES && isEditable,
      [BUTTON_IDS.FIND_LOCAL_REPLACEMENTS]: mode === VIEW_MODES.IMPORT,
      [ELEMENT_IDS.TARGET_PLAYLIST_CONTAINER]: mode === VIEW_MODES.IMPORT,
      // Scanning buttons are usually always visible in the details screen
      [BUTTON_IDS.FIND_UNAVAILABLE]: true,
      [BUTTON_IDS.FIND_VIDEO_TRACKS]: true,
      [BUTTON_IDS.FIND_DUPLICATE_TRACKS]: true,
      [BUTTON_IDS.IMPORT_FROM_FOLDER]: true,
      [BUTTON_IDS.IMPORT_FROM_FILE]: true,
      [BUTTON_IDS.LIST_ALL_TRACKS]: true
    };

    // 3. Apply visibility
    Object.entries(visibilityMap).forEach(([id, isVisible]) => {
      const el = document.getElementById(id);
      if (el) el.classList.toggle(CLASSES.HIDDEN, !isVisible);
    });

    // 4. Special cases
    if (mode === VIEW_MODES.IMPORT) {
      this.updateTargetPlaylistDisplay(this.bridge.targetPlaylist);
    }
  }

  /**
   * Updates visibility of bulk action buttons
   * @deprecated Use updateViewMode instead
   * @param {Object} options - { replace, add, remove, keep } visibility flags
   */
  updateActionButtonsVisibility(options = {}) {
    const replaceBtn = document.getElementById(CONSTANTS.UI.BUTTON_IDS.REPLACE_SELECTED);
    const removeBtn = document.getElementById(CONSTANTS.UI.BUTTON_IDS.REMOVE_SELECTED);
    const addBtn = document.getElementById(CONSTANTS.UI.BUTTON_IDS.ADD_SELECTED);
    const keepBtn = document.getElementById(CONSTANTS.UI.BUTTON_IDS.KEEP_ONLY_SELECTED);
    const moveBtn = document.getElementById(CONSTANTS.UI.BUTTON_IDS.MOVE_SELECTED);
    const copyBtn = document.getElementById(CONSTANTS.UI.BUTTON_IDS.COPY_SELECTED);

    if (replaceBtn && options.replace !== undefined) replaceBtn.classList.toggle(CONSTANTS.UI.CLASSES.HIDDEN, !options.replace);
    if (removeBtn && options.remove !== undefined) removeBtn.classList.toggle(CONSTANTS.UI.CLASSES.HIDDEN, !options.remove);
    if (addBtn && options.add !== undefined) addBtn.classList.toggle(CONSTANTS.UI.CLASSES.HIDDEN, !options.add);
    if (keepBtn && options.keep !== undefined) keepBtn.classList.toggle(CONSTANTS.UI.CLASSES.HIDDEN, !options.keep);
    if (moveBtn && options.move !== undefined) moveBtn.classList.toggle(CONSTANTS.UI.CLASSES.HIDDEN, !options.move);
    if (copyBtn && options.copy !== undefined) copyBtn.classList.toggle(CONSTANTS.UI.CLASSES.HIDDEN, !options.copy);
  }

  /**
   * Initializes search box event listeners
   */
  initSearchBox() {
    const searchInput = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.SEARCH_INPUT);
    const clearBtn = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.CLEAR_SEARCH_BTN);

    if (!searchInput || !clearBtn) return;
    if (searchInput.dataset.initialized) return;
    searchInput.dataset.initialized = 'true';

    const debouncedSearch = BrowserUtils.debounce((e) => this.filterGridItems(e.target.value), CONSTANTS.UI.DEBOUNCE_DELAY_MS);
    
    searchInput.addEventListener('input', (e) => {
      debouncedSearch(e);
      clearBtn.classList.toggle(CONSTANTS.UI.CLASSES.HIDDEN, !e.target.value);
    });

    clearBtn.addEventListener('click', () => {
      searchInput.value = '';
      clearBtn.classList.add(CONSTANTS.UI.CLASSES.HIDDEN);
      this.filterGridItems('');
      searchInput.focus();
    });
  }

  /**
   * Filters grid items based on search query
   */
  filterGridItems(query) {
    const normalizedQuery = query.toLowerCase().trim();
    const container = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.ITEMS_GRID_CONTAINER);
    if (!container) return;

    const rows = container.querySelectorAll(`.${CONSTANTS.UI.CLASSES.GRID_ROW}`);
    
    if (!normalizedQuery) {
      rows.forEach(row => row.classList.remove(CONSTANTS.UI.CLASSES.HIDDEN));
    } else {
      rows.forEach(row => {
        const searchString = row.dataset.searchString || '';
        row.classList.toggle(CONSTANTS.UI.CLASSES.HIDDEN, !searchString.includes(normalizedQuery));
      });
    }

    UIHelper.updateCheckAllCheckbox();
  }

  /**
   * Hides playlist loading indicator
   */
  hidePlaylistLoadingIndicator() {
    const loadingIndicator = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.PLAYLISTS_LOADING_INDICATOR);
    if (loadingIndicator) {
      loadingIndicator.classList.add(CONSTANTS.UI.CLASSES.HIDDEN);
    }
  }

  /**
   * Displays playlists in the selection grid
   * @param {Array} playlistsCache - Array of playlists to display
   * @param {Array} [fullCache] - Full array of all playlists for counts
   */
  displayPlaylistsForSelection(playlistsCache, fullCache) {
    const playlistsGrid = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.PLAYLISTS_GRID);
    if (!playlistsGrid) return;

    playlistsGrid.replaceChildren();
    this.updatePlaylistCounts(fullCache || playlistsCache);

    if (playlistsCache.length === 0) {
      const noPlaylistsMessage = UIHelper.createNoPlaylistsMessage();
      playlistsGrid.appendChild(noPlaylistsMessage);
      return;
    }

    playlistsCache.forEach((playlist) => {
      const card = PlaylistCard.render(playlist);
      card.addEventListener('click', () => {
        if (this.bridge.isSelectingTarget) {
          this.bridge.onTargetPlaylistSelected(playlist);
        } else {
          this.bridge.onPlaylistSelected(playlist);
        }
      });
      playlistsGrid.appendChild(card);
    });

    // Ensure footer actions and counts are visible when selection screen is active
    const selectionScreen = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.PLAYLIST_SELECTION_SCREEN);
    const isVisible = selectionScreen && !selectionScreen.classList.contains(CONSTANTS.UI.CLASSES.HIDDEN);
    if (isVisible) {
      document.getElementById(CONSTANTS.UI.ELEMENT_IDS.PLAYLIST_SELECTION_ACTIONS)?.classList.remove(CONSTANTS.UI.CLASSES.HIDDEN);
      document.getElementById(CONSTANTS.UI.ELEMENT_IDS.PLAYLIST_COUNTS)?.classList.remove(CONSTANTS.UI.CLASSES.HIDDEN);
    }
  }

  /**
   * Updates the target playlist display
   * @param {Object} playlist - The target playlist
   */
  updateTargetPlaylistDisplay(playlist) {
    const nameElement = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.TARGET_PLAYLIST_NAME);
    if (nameElement && playlist) {
      nameElement.textContent = playlist.title;
    }
  }

  /**
   * Updates the popup title
   */
  updatePopupTitle(title) {
    const titleElement = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.POPUP_TITLE);
    if (titleElement) {
      titleElement.textContent = title;
    }
  }

  /**
   * Shows or hides trigger buttons
   */
  showTriggerButtons(extSettings) {
    const navBarBtn = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.NAV_BTN);
    if (navBarBtn) {
      const shouldShow = !extSettings || extSettings.showNavButton !== false;
      navBarBtn.classList.toggle(CONSTANTS.UI.CLASSES.HIDDEN, !shouldShow);
    }

    const actionBtn = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.ACTION_BUTTONS);
    if (actionBtn) {
      const shouldShow = !extSettings || extSettings.showPlaylistButton !== false;
      actionBtn.classList.toggle(CONSTANTS.UI.CLASSES.HIDDEN, !shouldShow);
    }
  }

  /**
   * Injects action buttons into the YouTube Music page header
   */
  injectActionButtons(extSettings) {
    if (extSettings?.showPlaylistButton === false) return;

    const existingButtons = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.ACTION_BUTTONS);
    if (existingButtons) return;

    const header = document.querySelector(CONSTANTS.UI.SELECTORS.YT_MUSIC_HEADER);
    if (!header) return;

    const actionButtons = UIHelper.createActionButtons();
    actionButtons.addEventListener('click', () => this.bridge.showPopup());

    header.appendChild(actionButtons);
  }

  /**
   * Initializes the playlist refresh buttons
   */
  initRefreshButton() {
    const refreshBtn = document.getElementById(CONSTANTS.UI.BUTTON_IDS.REFRESH_PLAYLISTS);
    if (refreshBtn && !refreshBtn.dataset.initialized) {
      refreshBtn.dataset.initialized = 'true';
      refreshBtn.addEventListener('click', async () => {
        refreshBtn.disabled = true;
        const originalText = refreshBtn.textContent;
        refreshBtn.textContent = 'Loading...';
        await this.bridge.initPlaylistFetching(true, true);
        refreshBtn.disabled = false;
        refreshBtn.textContent = originalText;
      });
    }

    const loadAllBtn = document.getElementById(CONSTANTS.UI.BUTTON_IDS.LOAD_ALL_PLAYLISTS);
    if (loadAllBtn && !loadAllBtn.dataset.initialized) {
      loadAllBtn.dataset.initialized = 'true';
      loadAllBtn.addEventListener('click', async () => {
        loadAllBtn.disabled = true;
        const originalText = loadAllBtn.textContent;
        loadAllBtn.textContent = 'Loading...';
        await this.bridge.initPlaylistFetching(true, false);
        loadAllBtn.disabled = false;
        loadAllBtn.textContent = originalText;
      });
    }
  }
}
