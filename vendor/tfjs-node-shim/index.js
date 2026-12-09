const tf = require('@tensorflow/tfjs');
module.exports = tf;
module.exports.node = module.exports.node || {};
if (!module.exports.node.decodeImage) module.exports.node.decodeImage = () => { throw new Error('decodeImage not available in shim'); };
if (!module.exports.node.encodeJpeg) module.exports.node.encodeJpeg = () => { throw new Error('encodeJpeg not available in shim'); };
