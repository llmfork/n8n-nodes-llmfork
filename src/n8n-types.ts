export type IDataObject = Record<string, unknown>;

export interface IPropertyOptions {
  name: string;
  value: string | number | boolean;
  description?: string;
  action?: string;
}

export interface INodeProperties {
  displayName: string;
  name: string;
  type:
    | 'string'
    | 'number'
    | 'boolean'
    | 'options'
    | 'multiOptions'
    | 'collection'
    | 'json'
    | 'notice';
  default: string | number | boolean | IDataObject | string[];
  required?: boolean;
  description?: string;
  placeholder?: string;
  noDataExpression?: boolean;
  typeOptions?: {
    password?: boolean;
    rows?: number;
    minValue?: number;
    maxValue?: number;
    numberPrecision?: number;
  };
  options?: IPropertyOptions[];
  displayOptions?: {
    show?: Record<string, Array<string | number | boolean>>;
    hide?: Record<string, Array<string | number | boolean>>;
  };
}

export interface ICredentialTestRequest {
  request: {
    baseURL?: string;
    url: string;
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';
    headers?: Record<string, string>;
    body?: IDataObject;
  };
}

export interface IAuthenticateGeneric {
  type: 'generic';
  properties: {
    headers?: Record<string, string>;
    qs?: Record<string, string>;
    body?: Record<string, string>;
  };
}

export interface ICredentialType {
  name: string;
  displayName: string;
  documentationUrl?: string;
  properties: INodeProperties[];
  authenticate?: IAuthenticateGeneric;
  test?: ICredentialTestRequest;
}

export interface INodeExecutionData {
  json: IDataObject;
  pairedItem?: {
    item: number;
    input?: number;
  };
}

export interface INodeTypeDescription {
  displayName: string;
  name: string;
  group: string[];
  version: number;
  subtitle?: string;
  description: string;
  defaults: {
    name: string;
  };
  inputs: string[];
  outputs: string[];
  credentials?: Array<{
    name: string;
    required?: boolean;
  }>;
  properties: INodeProperties[];
}

export interface IExecuteFunctions {
  getInputData(inputIndex?: number, connectionType?: string): INodeExecutionData[];
  getNodeParameter(
    parameterName: string,
    itemIndex: number,
    fallbackValue?: unknown,
  ): unknown;
  getCredentials(type: string, itemIndex?: number): Promise<IDataObject>;
  continueOnFail(): boolean;
}

export interface INodeType {
  description: INodeTypeDescription;
  execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]>;
}
