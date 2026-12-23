// Import it before anything that reads the config: X-Forwarded-For then stands for the client address.
process.env.TRUST_PROXY = 'loopback';
