module.exports = { join: (...p) => p.filter(Boolean).join('/'), dirname: (p) => p.split('/').slice(0, -1).join('/') };
