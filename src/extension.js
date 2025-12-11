const vscode = require('vscode');
const { FitsEditorProvider } = require('./fitsEditor');

/**
 * @param {vscode.ExtensionContext} context
 */
function activate(context) {
    context.subscriptions.push(FitsEditorProvider.register(context));
}

function deactivate() {}

module.exports = {
    activate,
    deactivate
};
