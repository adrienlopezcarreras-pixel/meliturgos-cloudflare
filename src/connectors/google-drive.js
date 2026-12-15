import { Connector } from './sdk.js';
export const definition = Object.freeze({
  "id": "google-drive",
  "provider": "google",
  "auth_type": "OAUTH2",
  "probe": "https://www.googleapis.com/drive/v3/about?fields=user",
  "secret_references": [
    "GOOGLE_OAUTH_CLIENT_ID",
    "GOOGLE_OAUTH_CLIENT_SECRET"
  ],
  "capabilities": [
    "drive.files.list",
    "drive.files.search",
    "drive.files.read",
    "drive.files.create",
    "drive.files.update",
    "drive.files.delete"
  ],
  "oauth_connector_id": "google-drive",
  "oauth_scopes": {
    "access": "https://www.googleapis.com/auth/drive.file"
  }
});
// Runtime execution is registered through CapabilityBus; owner OAuth tokens resolve from the encrypted D1 vault.
export const createConnector = options => new Connector(definition,options);
