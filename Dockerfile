# Use a lightweight Node.js image
FROM node:24-alpine

# Install the VS Code Extension manager globally
RUN npm install -g @vscode/vsce

# Set the working directory inside the container
WORKDIR /app

# When the container runs, package the extension
CMD ["vsce", "package"]