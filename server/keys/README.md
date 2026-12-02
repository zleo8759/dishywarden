# Cloud server public key

Save the RSA public key of the cloud monitoring server (PEM, 2048 bits or more) in
this directory as `cloud-public-key.pem`. It is then shipped with the package.

- **With this file**: the software encrypts what it reports to this key and checks the
  key the cloud publishes (`GET /api/v1/public-key`) against it; if they differ,
  reporting stops.
- **Without this file**: no key check; the key fetched from the cloud is used as it
  comes.

The environment variable `HEARTBEAT_PUBKEY` does the same as this file and takes
precedence.
