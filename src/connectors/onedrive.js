import { Connector } from './sdk.js';
export const definition = Object.freeze({
  "id": "onedrive",
  "provider": "microsoft",
  "auth_type": "OAUTH2",
  "probe": "https://graph.microsoft.com/v1.0/me/drive",
  "secret_references": [
    "ONEDRIVE_ACCESS_TOKEN"
  ],
  "capabilities": [
    "onedrive.files.list",
    "onedrive.files.search",
    "onedrive.files.read",
    "onedrive.files.write",
    "onedrive.files.delete"
  ],
  "oauth_connector_id": "microsoft-onedrive"
});
// Runtime execution is registered through CapabilityBus; owner OAuth tokens resolve from the encrypted D1 vault.
export const createConnector = options => new Connector(definition,options);
