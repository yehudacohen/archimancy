export class PublicPackageOutputError extends Error {constructor(check:string,options?:ErrorOptions);}
export function writeNewPublicPackageFile(path:string,bytes:Uint8Array):Promise<void>;
export function copyNewPublicPackageFile(name:string,source:string,destination:string,part:string):Promise<void>;
export function copyNewPublicPackageTree(name:string,source:string,destination:string,prefix?:string):Promise<void>;
export function assertPublishableManifestMode(packageDirectory:string):Promise<void>;
export function assertPublishableDistModes(name:string,path:string):Promise<void>;
