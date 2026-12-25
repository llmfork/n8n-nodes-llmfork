import { DEFAULT_BASE_URL } from '../helpers.js';
import type {
  IAuthenticateGeneric,
  ICredentialTestRequest,
  ICredentialType,
  INodeProperties,
} from '../n8n-types.js';

export class LlmForkApi implements ICredentialType {
  name = 'llmForkApi';
  displayName = 'LLMFork API';
  documentationUrl = 'https://llmfork.com/agents/n8n';

  properties: INodeProperties[] = [
    {
      displayName: 'API Key',
      name: 'apiKey',
      type: 'string',
      typeOptions: {
        password: true,
      },
      default: '',
      required: true,
      placeholder: 'sk-lfrk-v1-...',
      description: 'Virtual API key generated in the LLMFork dashboard.',
    },
    {
      displayName: 'Base URL',
      name: 'baseUrl',
      type: 'string',
      default: DEFAULT_BASE_URL,
      required: false,
      placeholder: DEFAULT_BASE_URL,
      description:
        'Gateway base URL. Trailing slashes and optional /v1 suffix are stripped automatically. Plaintext HTTP is allowed strictly for loopback hosts.',
    },
  ];

  authenticate: IAuthenticateGeneric = {
    type: 'generic',
    properties: {
      headers: {
        Authorization: '=Bearer {{$credentials.apiKey}}',
      },
    },
  };

  test: ICredentialTestRequest = {
    request: {
      baseURL:
        '={{($credentials.baseUrl || "https://api.llmfork.com").trim().replace(/\\/+$/, "").replace(/\\/v1$/i, "").replace(/\\/+$/, "") || "https://api.llmfork.com"}}',
      url: '/v1/models',
      method: 'GET',
    },
  };
}
