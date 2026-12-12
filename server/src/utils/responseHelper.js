export const success = (message, data = null, meta = null) => {
  const response = {
    success: true,
    message
  };
  if (data !== null) response.data = data;
  if (meta !== null) response.meta = meta;
  return response;
};

export const errorResponse = (message, errorCode = 'INTERNAL_ERROR') => {
  return {
    success: false,
    message,
    errorCode
  };
};
