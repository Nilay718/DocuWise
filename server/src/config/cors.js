const getAllowedOrigins = () => {
  const configured = process.env.CORS_ORIGIN;
  if (!configured || configured === '*') return '*';
  if (configured.includes(',')) {
    return configured.split(',').map((o) => o.trim()).filter(Boolean);
  }
  return configured;
};

export const corsOptions = {
  origin: (origin, callback) => {
    const allowed = getAllowedOrigins();
    // Allow non-browser requests (e.g. mobile apps, curl, server-to-server) or wildcard
    if (!origin || allowed === '*') {
      return callback(null, true);
    }
    if (Array.isArray(allowed)) {
      return callback(null, allowed.includes(origin));
    }
    return callback(null, allowed === origin);
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  credentials: true,
};
