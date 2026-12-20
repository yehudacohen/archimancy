import { app } from '@archimancy/archimancy';
import { Installation, InstallationStatus } from './installation';

export const application = app("support-inbox", {
  namespace: applicationNamespace("support-inbox"),
  spec: Installation,
  status: InstallationStatus,
});

function applicationNamespace(name: string): string {
  return `${name}-system`;
}
