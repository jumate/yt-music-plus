import { StorageManager } from './utils/storage.js';
import { MessageManager } from './utils/messages.js';
import { CONSTANTS } from './utils/constants.js';

/**
 * OptionsPage - Manages the extension's options/settings page
 * Handles loading, saving, and resetting user preferences
 */
class OptionsPage {
  constructor() {
    this.defaultSettings = CONSTANTS.SETTINGS.DEFAULT;
    this.storageManager = new StorageManager();
    this.form = document.getElementById('yt-music-plus-settingsForm');
    this.statusMessage = document.getElementById('yt-music-plus-statusMessage');
    this.jsonFileInput = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.JSON_FILE_INPUT);
    this.importChangesBtn = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.IMPORT_CHANGES_BTN);
    this.importProgress = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.IMPORT_PROGRESS);
    this.importSummary = document.getElementById(CONSTANTS.UI.ELEMENT_IDS.IMPORT_SUMMARY);
    
    this.initializeEventListeners();
    this.loadSettings();
    this.displayVersion();
  }

  /**
   * Displays the extension version from manifest
   */
  displayVersion() {
    const versionElement = document.getElementById('yt-music-plus-versionNumber');
    if (versionElement) {
      const manifest = chrome.runtime.getManifest();
      versionElement.textContent = `v${manifest.version}`;
    }
  }

  /**
   * Initializes form event listeners
   */
  initializeEventListeners() {
    this.form.addEventListener('submit', (e) => this.handleSave(e));
    this.form.addEventListener('reset', (e) => this.handleReset(e));
    this.importChangesBtn?.addEventListener('click', () => this.handleImportChanges());
    chrome.runtime.onMessage?.addListener((message) => {
      if (message?.action === CONSTANTS.MESSAGE_TYPES.IMPORT_PROGRESS) {
        this.updateImportProgress(message.done, message.total);
      }
    });
  }

  /**
   * Loads settings from storage and populates form fields
   * Uses default settings as fallback if no stored settings exist
   * @async
   * @returns {Promise<void>}
   */
  async loadSettings() {
    try {
      const storedSettings = await this.storageManager.get(Object.keys(this.defaultSettings));
      const finalSettings = { ...this.defaultSettings, ...storedSettings };

      // Initialize storage with defaults if empty
      if (Object.keys(storedSettings).length === 0) {
        await this.storageManager.set(this.defaultSettings);
      }

      // Populate form fields from settings
      Object.entries(finalSettings).forEach(([key, value]) => {
        const element = document.getElementById(key);
        if (element) {
          if (element.type === 'checkbox') {
            element.checked = value;
          } else {
            element.value = value;
          }
        }
      });
    } catch (error) {
      this.showStatus('Failed to load settings', 'error');
    }
  }

  /**
   * Saves form settings to storage and notifies background script
   * @async
   * @param {Event} e - Form submit event
   * @returns {Promise<void>}
   */
  async handleSave(e) {
    e.preventDefault();

    try {
      const settings = this.extractFormSettings();

      // Save to extension storage
      await this.storageManager.set(settings);

      // Notify background script of setting changes
      chrome.runtime.sendMessage({
        action: 'settingsUpdated',
        settings,
      });

      this.showStatus('Settings saved successfully!', 'success');
    } catch (error) {
      this.showStatus('Failed to save settings', 'error');
    }
  }

  /**
   * Extracts form field values into a settings object
   * Handles different input types (checkbox, number, text)
   * @returns {Object} Settings object with form values
   */
  extractFormSettings() {
    const settings = {};

    for (const element of this.form.elements) {
      // Skip elements without a name attribute
      if (!element.name) continue;

      if (element.type === 'checkbox') {
        settings[element.name] = element.checked;
      } else if (element.type === 'number') {
        settings[element.name] = parseInt(element.value) || 0;
      } else {
        settings[element.name] = element.value;
      }
    }

    return settings;
  }

  /**
   * Imports changes from the selected JSON file into the active YouTube Music tab
   * @async
   */
  async handleImportChanges() {
    const file = this.jsonFileInput?.files?.[0];
    if (!file) {
      this.showImportSummary('Please select a JSON file to import.', 'error');
      return;
    }

    this.resetImportUI();

    try {
      const jsonString = await file.text();
      const tabId = await this.getActiveYouTubeMusicTabId();
      if (!tabId) {
        this.showImportSummary('No YouTube Music tab found. Open YouTube Music and try again.', 'error');
        return;
      }

      const response = await MessageManager.sendToContent(
        { action: CONSTANTS.MESSAGE_TYPES.IMPORT_CHANGES_JSON, jsonString },
        tabId
      );

      if (!response || response.success === false || response.error) {
        this.showImportSummary(`Import failed: ${response?.message || response?.error || 'unknown error'}`, 'error');
        return;
      }

      this.displayImportResults(response.results || []);
    } catch (error) {
      this.showImportSummary(`Import failed: ${error.message}`, 'error');
    }
  }

  /**
   * Finds the active YouTube Music tab, falling back to the first match
   * @returns {Promise<number|null>} Tab ID or null
   */
  getActiveYouTubeMusicTabId() {
    return new Promise((resolve) => {
      chrome.tabs.query({ url: '*://music.youtube.com/*' }, (tabs) => {
        const activeTab = (tabs || []).find((tab) => tab.active) || (tabs || [])[0];
        resolve(activeTab?.id ?? null);
      });
    });
  }

  /**
   * Updates the import progress bar
   * @param {number} done - Completed actions
   * @param {number} total - Total actions
   */
  updateImportProgress(done, total) {
    if (!this.importProgress) return;
    this.importProgress.classList.remove(CONSTANTS.UI.CLASSES.HIDDEN);
    this.importProgress.max = total || 1;
    this.importProgress.value = done;
  }

  /**
   * Resets import progress and summary UI to their initial hidden state
   */
  resetImportUI() {
    if (this.importProgress) {
      this.importProgress.max = 100;
      this.importProgress.value = 0;
      this.importProgress.classList.add(CONSTANTS.UI.CLASSES.HIDDEN);
    }
    if (this.importSummary) {
      this.importSummary.textContent = '';
      this.importSummary.className = `yt-music-plus-import-summary ${CONSTANTS.UI.CLASSES.HIDDEN}`;
    }
  }

  /**
   * Displays a summary of the executed import actions
   * @param {Array<Object>} results - Per-action results
   */
  displayImportResults(results) {
    const total = results.length;
    const succeeded = results.filter((result) => result.success).length;
    const failed = total - succeeded;
    const type = failed === 0 ? 'success' : (succeeded === 0 ? 'error' : 'info');
    this.showImportSummary(
      `Import finished: ${succeeded} succeeded, ${failed} failed out of ${total}.`,
      type
    );
  }

  /**
   * Shows the import summary with a status style
   * @param {string} message - Summary text
   * @param {string} type - Message type (success, error, info)
   */
  showImportSummary(message, type = 'info') {
    if (!this.importSummary) return;
    this.importSummary.textContent = message;
    this.importSummary.className = `yt-music-plus-import-summary ${type}`;
  }

  /**
   * Resets settings to defaults with user confirmation
   * @async
   * @param {Event} e - Form reset event
   * @returns {Promise<void>}
   */
  async handleReset(e) {
    if (!confirm('Are you sure you want to reset to default settings?')) {
      e.preventDefault();
      return;
    }

    try {
      await this.storageManager.set(this.defaultSettings);
      await this.loadSettings();
      this.showStatus('Settings reset to default.', 'success');
    } catch (error) {
      this.showStatus('Failed to reset settings', 'error');
    }
  }

  /**
   * Displays status message with auto-hide on timeout
   * @param {string} message - Message to display
   * @param {string} type - Message type (success, error, info)
   */
  showStatus(message, type = 'success') {
    this.statusMessage.textContent = message;
    this.statusMessage.className = `yt-music-plus-status-message show ${type}`;

    setTimeout(() => {
      this.statusMessage.classList.remove('show');
    }, CONSTANTS.UI.STATUS_DURATION_MS);
  }
}

// Initialize when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
  new OptionsPage();
});
