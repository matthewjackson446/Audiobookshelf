// TaleVault Server: copied from Audiobookshelf v2.38.0 server/libs/xml/escapeForXML.js (https://github.com/advplyr/audiobookshelf). The xml package, MIT (see LICENSE).
var XML_CHARACTER_MAP = {
  '&': '&amp;',
  '"': '&quot;',
  "'": '&apos;',
  '<': '&lt;',
  '>': '&gt;'
};

function escapeForXML(string) {
  return string && string.replace
    ? string.replace(/([&"<>'])/g, function (str, item) {
      return XML_CHARACTER_MAP[item];
    })
    : string;
}

module.exports = escapeForXML;