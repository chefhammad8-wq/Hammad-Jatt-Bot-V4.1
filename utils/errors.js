'use strict';

class AppError extends Error {
  constructor(statusCode, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

function appError(statusCode, code, message, details) {
  return new AppError(statusCode, code, message, details);
}

function badRequest(message, code = 'BAD_REQUEST', details) {
  return new AppError(400, code, message, details);
}

function forbidden(message = 'You do not have permission to perform this action.', code = 'FORBIDDEN') {
  return new AppError(403, code, message);
}

function notFound(message = 'The requested item was not found.', code = 'NOT_FOUND') {
  return new AppError(404, code, message);
}

function conflict(message, code = 'CONFLICT') {
  return new AppError(409, code, message);
}

function tooLarge(message = 'Request body is too large.', code = 'PAYLOAD_TOO_LARGE') {
  return new AppError(413, code, message);
}

function toPublicError(err) {
  if (err instanceof AppError) {
    const out = { statusCode: err.statusCode, code: err.code, message: err.message };
    if (err.details !== undefined) out.details = err.details;
    return out;
  }
  const code = err && err.code;
  if (code === 'ENOENT') return { statusCode: 404, code: 'NOT_FOUND', message: 'The requested resource was not found.' };
  if (code === 'EACCES' || code === 'EPERM') {
    return { statusCode: 403, code: 'PERMISSION_DENIED', message: 'Permission denied while accessing a local file or folder.' };
  }
  if (code === 'EBUSY') return { statusCode: 409, code: 'RESOURCE_BUSY', message: 'The file or folder is in use by another process.' };
  return {
    statusCode: 500,
    code: 'INTERNAL_ERROR',
    message: 'Unexpected backend error. Details were written to the error log.'
  };
}

module.exports = {
  AppError,
  appError,
  badRequest,
  forbidden,
  notFound,
  conflict,
  tooLarge,
  toPublicError
};
