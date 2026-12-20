import { applicationLocalPostgresResourceProps, type ApplicationLocalPostgresResourceInput } from '../../src/local-postgres-resources.js';

/** The mounts Docker reports for the container the resource plan declares on this host. */
export function localPostgresInspectMounts(resource: ApplicationLocalPostgresResourceInput): Record<string, unknown>[] {
  return (applicationLocalPostgresResourceProps(resource).container.volumes ?? []).map(volume =>
    volume.containerPath === '/var/lib/postgresql/data'
      ? { Type: 'volume', Name: resource.volumeName, Destination: volume.containerPath, RW: true }
      : { Type: 'bind', Source: volume.hostPath, Destination: volume.containerPath, RW: false });
}
