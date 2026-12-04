const { z } = require('zod');

function validateBody(schema) {
  return (req, res, next) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid request payload',
        issues: parsed.error.issues.map(i => `${i.path.join('.') || 'body'}: ${i.message}`),
      });
    }
    req.body = parsed.data;
    next();
  };
}

function validateIntParam(paramName = 'id') {
  return (req, res, next) => {
    const raw = req.params[paramName];
    if (!/^\d+$/.test(String(raw || ''))) {
      return res.status(400).json({ error: `Invalid ${paramName} parameter` });
    }
    next();
  };
}

function createFileFilter(allowedExtensionsRegex, allowedMimeSubstrings = []) {
  return (_req, file, cb) => {
    const extOk = allowedExtensionsRegex.test(file.originalname || '');
    const mime = String(file.mimetype || '').toLowerCase();
    const mimeOk = allowedMimeSubstrings.length === 0
      || allowedMimeSubstrings.some(sub => mime.includes(sub));
    if (extOk && mimeOk) {
      return cb(null, true);
    }
    return cb(new Error('Unsupported file type uploaded'));
  };
}

const spreadsheetFileFilter = createFileFilter(
  /\.(xlsx|xls|csv)$/i,
  ['spreadsheet', 'excel', 'csv', 'octet-stream', 'text/plain']
);

const pdfFileFilter = createFileFilter(/\.pdf$/i, ['pdf', 'octet-stream']);

module.exports = {
  z,
  validateBody,
  validateIntParam,
  createFileFilter,
  spreadsheetFileFilter,
  pdfFileFilter,
};
