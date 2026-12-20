/**
 * The methods of a native model handle, the one list the runtime handle and the compiler share. The compiler binds a
 * captured `Model.<method>` call by these names, and the runtime handle carries exactly these, so a call the type
 * checker accepts is always bound to the method it names.
 */
export const applicationNativeModelReadMethods = ['get', 'require', 'find', 'findPage', 'count', 'aggregate'] as const;
export const applicationNativeModelWriteMethods = ['insert', 'edit', 'delete', 'deleteMany'] as const;
export const applicationNativeModelMethods = [...applicationNativeModelReadMethods, ...applicationNativeModelWriteMethods] as const;

export type ApplicationNativeModelReadMethod = (typeof applicationNativeModelReadMethods)[number];
export type ApplicationNativeModelMethod = (typeof applicationNativeModelMethods)[number];

/** Whether a member name is a native model handle method. */
export function isApplicationNativeModelMethod(name: string | undefined): name is ApplicationNativeModelMethod {
  return applicationNativeModelMethods.some((method) => method === name);
}
