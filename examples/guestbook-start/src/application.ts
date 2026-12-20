import { ApplicationHost, Certificate, DnsPublication, HttpExposure } from '@archimancy/archimancy';
import { app } from './app';
import { GuestBook, GuestBookEntry, PublishedEntries } from './models';
import { platformBindings } from './platform';

const hostImplementation = ApplicationHost.kubernetes({
  namespace: platformBindings?.namespace ?? process.env.ARCHIMANCY_NAMESPACE ?? 'guestbook',
  replicas: Number(process.env.ARCHIMANCY_WEB_REPLICAS ?? '1'),
  resources: {
    requests: { cpu: '100m', memory: '128Mi' },
    limits: { memory: '256Mi' },
  },
  // The web host is stateless: on a shared platform it runs on spot capacity.
  ...(platformBindings ? { scheduling: platformBindings.placement.stateless } : {}),
});
export const host = app.provide(ApplicationHost, hostImplementation);

const publicHostname = process.env.ARCHIMANCY_PUBLIC_HOSTNAME;
if (platformBindings) {
  // The platform's Gateway listener terminates TLS and its external-dns
  // publishes the hostname; GuestBook only attaches its route.
  app.provide(HttpExposure, HttpExposure.gateway({
    gateway: platformBindings.gateway,
    listener: platformBindings.gateway.listener,
    hostnames: [platformBindings.hostname],
  }));
} else if (publicHostname) {
  app.provide(HttpExposure, HttpExposure.ingress());
  app.provide(
    Certificate,
    Certificate.certManager({
      issuerRef: {
        name: process.env.ARCHIMANCY_CERTIFICATE_ISSUER ?? 'letsencrypt-prod',
        kind: 'ClusterIssuer',
      },
    }),
  );
  app.provide(DnsPublication, DnsPublication.externalDns());
} else {
  // OrbStack exposes NodePorts directly on macOS loopback. A local deployment
  // therefore has an endpoint the deployer can authoritatively verify without
  // assuming an ingress controller or editing /etc/hosts.
  app.provide(HttpExposure, HttpExposure.nodePort({
    host: '127.0.0.1',
    nodePort: Number(process.env.ARCHIMANCY_NODE_PORT ?? '30081'),
  }));
}

// The one deployment profile (`--profile kubernetes`): a Kubernetes cluster,
// OrbStack locally or a shared platform through ARCHIMANCY_PLATFORM_BINDINGS,
// with this host and the bindings above.
app.profile('kubernetes', (profile) => profile.provide(ApplicationHost, hostImplementation));

const managedEdge = Boolean(publicHostname) && !platformBindings;
app.expose('web', {
  service: host,
  hostnames: [platformBindings?.hostname ?? publicHostname ?? 'guestbook.localhost'],
  tls: managedEdge ? { mode: 'managed' } : { mode: 'disabled' },
  dns: managedEdge ? { mode: 'managed' } : { mode: 'disabled' },
});

export { app, GuestBook, GuestBookEntry, PublishedEntries };
