// @ts-check

// Core's Ui for VS Code: the questions and navigation the stage map asks for, made
// with the same VS Code calls the map used before it moved to core.

/** @param {any} api */
function createUi(api) {
  return {
    /** @param {{ title: string, value?: string, prompt?: string }} options */
    input: (options) => api.window.showInputBox(options),
    /** @param {any[]} items @param {{ title: string }} options */
    pick: (items, options) => api.window.showQuickPick(items, options),
    /** @param {string} message @param {string} action */
    confirm: (message, action) => api.window.showInformationMessage(message, { modal: true }, action),
    /** @param {string} file @param {{ preview?: boolean, column?: any }} [options] */
    async openFile(file, { preview = true, column } = {}) {
      await api.window.showTextDocument(await api.workspace.openTextDocument(api.Uri.file(file)), {
        preview,
        viewColumn: column ?? api.ViewColumn.Beside,
      });
    },
    /** @param {string} url */
    openExternal: async (url) => (api.env?.openExternal ? api.env.openExternal(api.Uri.parse(url)) : false),
    /** @param {string} dir */
    revealInOS: async (dir) => {
      await api.commands?.executeCommand?.('revealFileInOS', api.Uri.file(dir));
    },
    /** @param {string} query */
    openSettings: async (query) => {
      await api.commands?.executeCommand?.('workbench.action.openSettings', query);
    },
  };
}

module.exports = { createUi };
