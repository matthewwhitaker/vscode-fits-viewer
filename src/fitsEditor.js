const vscode = require('vscode');
const path = require('path');
const cp = require('child_process');

class FitsEditorProvider {

    static viewType = 'fits-viewer.fitsPreview';

    constructor(context) {
        this.context = context;
    }

    static register(context) {
        const provider = new FitsEditorProvider(context);
        return vscode.window.registerCustomEditorProvider(FitsEditorProvider.viewType, provider);
    }

    async openCustomDocument(uri, openContext, token) {
        return { uri, dispose: () => { } };
    }

    async resolveCustomEditor(document, webviewPanel, _token) {
        webviewPanel.webview.options = { enableScripts: true };
        webviewPanel.webview.html = this.getHtmlForWebview(webviewPanel.webview);

        webviewPanel.webview.onDidReceiveMessage(async (e) => {
            switch (e.type) {
                case 'ready':
                    this.runPython(document.uri, 'info', 0, webviewPanel);
                    break;
                case 'loadTable':
                    this.runPython(document.uri, 'table', e.hduIndex, webviewPanel);
                    break;
            }
        });
    }

    async getPythonPath() {
        const pythonExtension = vscode.extensions.getExtension('ms-python.python');
        if (pythonExtension) {
            if (!pythonExtension.isActive) await pythonExtension.activate();
            const exports = pythonExtension.exports;
            
            // 2024+ API
            if (exports.environments) {
                const env = exports.environments.getActiveEnvironmentPath();
                if (env && env.path) return env.path;
            }
            // Legacy API
            if (exports.settings && exports.settings.getExecutionDetails) {
                const details = exports.settings.getExecutionDetails(this.context.resourceUri);
                if (details?.execCommand?.[0]) return details.execCommand[0];
            }
        }
        const config = vscode.workspace.getConfiguration('fitsViewer');
        return config.get('pythonPath') || 'python';
    }

    async runPython(resource, command, hduIndex, panel) {
        const pythonPath = await this.getPythonPath();
        const scriptPath = path.join(this.context.extensionPath, 'src', 'python', 'fits_handler.py');
        
        const args = [scriptPath, resource.fsPath, '--command', command];
        if (command === 'table') {
            args.push('--hdu', hduIndex.toString());
        }

        const child = cp.spawn(pythonPath, args);

        let stdoutBuffer = [];
        let stderrBuffer = [];

        // 1. Listen for data chunks (streaming)
        child.stdout.on('data', (chunk) => {
            stdoutBuffer.push(chunk);
        });

        child.stderr.on('data', (chunk) => {
            stderrBuffer.push(chunk);
        });

        // 2. Handle process exit
        child.on('close', (code) => {
            const stdout = Buffer.concat(stdoutBuffer).toString();
            const stderr = Buffer.concat(stderrBuffer).toString();

            if (code !== 0) {
                // Check for missing dependencies
                if (stderr && stderr.includes("ModuleNotFoundError")) {
                    panel.webview.postMessage({ 
                        type: 'error', 
                        message: "Missing Python dependencies." 
                    });
                    this.handleMissingDependencies(pythonPath);
                    return;
                }

                const msg = `Error running Python.\ncode: ${code}\nstderr: ${stderr}`;
                panel.webview.postMessage({ type: 'error', message: msg });
                return;
            }

            // Success: Parse the JSON
            try {
                const response = JSON.parse(stdout);
                if (response.status === 'success') {
                    panel.webview.postMessage({ type: command, data: response.data });
                } else {
                    panel.webview.postMessage({ type: 'error', message: response.message });
                }
            } catch (parseError) {
                panel.webview.postMessage({ type: 'error', message: `Failed to parse table output ${parseError.message}` });
            }
        });

        // 3. Handle spawn errors (e.g. invalid python path)
        child.on('error', (err) => {
            panel.webview.postMessage({ type: 'error', message: `Failed to spawn Python process: ${err.message}` });
        });
    }

    /**
     * Shows a notification with buttons to Install or Switch Env
     */
    async handleMissingDependencies(pythonPath) {
        const installMsg = "Install Dependencies";
        const switchMsg = "Select Python Environment";

        // Show the error message with our custom actions
        const selection = await vscode.window.showErrorMessage(
            "FITS Viewer requires 'astropy' and 'pandas' to function.",
            installMsg,
            switchMsg
        );

        if (selection === switchMsg) {
            // Trigger the native VS Code Python Interpreter Picker
            vscode.commands.executeCommand("python.setInterpreter");
        } 
        else if (selection === installMsg) {
            // Open a terminal and run the install command so the user can see progress
            const terminal = vscode.window.createTerminal("FITS Installer");
            terminal.show();
            // We use quotes around pythonPath to handle spaces in folder names (common on Mac/Windows)
            terminal.sendText(`"${pythonPath}" -m pip install astropy pandas`);
        }
    }

    getHtmlForWebview(webview) {
        return `
            <!DOCTYPE html>
            <html lang="en">
            <head>
                <meta charset="UTF-8">
                <style>
                    body { font-family: var(--vscode-font-family); padding: 20px; color: var(--vscode-editor-foreground); }
                    table { border-collapse: collapse; width: 100%; margin-top: 20px; }
                    th, td { border: 1px solid var(--vscode-widget-border); padding: 8px; text-align: left; }
                    th { background-color: var(--vscode-editor-background); }
                    .hdu-btn { 
                        margin: 5px; padding: 10px; 
                        background: var(--vscode-button-background); 
                        color: var(--vscode-button-foreground);
                        border: none; cursor: pointer;
                    }
                    .hdu-btn:hover { background: var(--vscode-button-hoverBackground); }
                    .error { 
                        color: var(--vscode-errorForeground); 
                        border: 1px solid var(--vscode-errorForeground); 
                        padding: 10px; 
                        margin-bottom: 10px;
                        display: none;
                    }
                </style>
            </head>
            <body>
                <h2>FITS Inspector</h2>
                <div id="error-container" class="error"></div>
                
                <div id="hdu-list">Loading HDUs...</div>
                <div id="table-container"></div>

                <script>
                    const vscode = acquireVsCodeApi();
                    
                    vscode.postMessage({ type: 'ready' });

                    window.addEventListener('message', event => {
                        const message = event.data;
                        const errorDiv = document.getElementById('error-container');
                        
                        if (message.type === 'error') {
                            errorDiv.innerText = message.message;
                            errorDiv.style.display = 'block';
                            return;
                        }

                        errorDiv.style.display = 'none';

                        if (message.type === 'info') {
                            renderHDUs(message.data);
                        } else if (message.type === 'table') {
                            renderTable(message.data);
                        }
                    });

                    function renderHDUs(hdus) {
                        const container = document.getElementById('hdu-list');
                        container.innerHTML = '<h3>Select HDU:</h3>';
                        hdus.forEach(hdu => {
                            const btn = document.createElement('button');
                            btn.className = 'hdu-btn';
                            btn.innerText = \`Index \${hdu.index}: \${hdu.name} (\${hdu.type})\`;
                            
                            if (hdu.is_table) {
                                btn.onclick = () => {
                                    document.getElementById('table-container').innerText = "Loading table data...";
                                    vscode.postMessage({ type: 'loadTable', hduIndex: hdu.index });
                                };
                            } else {
                                btn.disabled = true;
                                btn.innerText += " [Image - Not supported yet]";
                            }
                            container.appendChild(btn);
                        });
                    }

                    function renderTable(tableData) {
                        const container = document.getElementById('table-container');
                        container.innerHTML = ''; 
                        
                        const table = document.createElement('table');
                        const thead = document.createElement('thead');
                        const tbody = document.createElement('tbody');
                        
                        const trHead = document.createElement('tr');
                        tableData.columns.forEach(col => {
                            const th = document.createElement('th');
                            th.innerText = col;
                            trHead.appendChild(th);
                        });
                        thead.appendChild(trHead);
                        
                        // Limit rows for performance
                        const maxRows = 100; 
                        tableData.data.slice(0, maxRows).forEach(row => {
                            const tr = document.createElement('tr');
                            row.forEach(cell => {
                                const td = document.createElement('td');
                                td.innerText = cell;
                                tr.appendChild(td);
                            });
                            tbody.appendChild(tr);
                        });

                        table.appendChild(thead);
                        table.appendChild(tbody);
                        container.appendChild(table);
                        
                        if(tableData.data.length > maxRows) {
                           const note = document.createElement('p');
                           note.innerText = \`Showing first \${maxRows} of \${tableData.data.length} rows.\`;
                           container.appendChild(note);
                        }
                    }
                </script>
            </body>
            </html>
        `;
    }
}

module.exports = { FitsEditorProvider };