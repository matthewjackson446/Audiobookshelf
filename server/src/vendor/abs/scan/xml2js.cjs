// TaleVault Server: xml2js's parseString with its default options (explicitArray, attributes under "$", text under "_",
// whitespace-only text dropped), built on htmlparser2 so the copied parsers get the same objects upstream's xml2js
// gives them. Upstream's parser is strict and fails on malformed XML; this one is lenient.
const { Parser } = require('htmlparser2')

function parse(xml) {
  const stack = []
  let result = null
  const parser = new Parser(
    {
      onopentag(name, attribs) {
        const obj = { _: '' }
        if (Object.keys(attribs).length) obj.$ = { ...attribs }
        stack.push({ name, obj, cdata: false })
      },
      ontext(text) {
        const top = stack[stack.length - 1]
        if (top) top.obj._ += text
      },
      oncdatastart() {
        const top = stack[stack.length - 1]
        if (top) top.cdata = true
      },
      onclosetag() {
        const { name, obj: node, cdata } = stack.pop()
        let obj = node
        let emptyStr = ''
        if (/^\s*$/.test(obj._) && !cdata) {
          emptyStr = obj._
          delete obj._
        } else if (Object.keys(obj).length === 1) {
          obj = obj._
        }
        if (typeof obj === 'object' && !Object.keys(obj).length) obj = emptyStr
        const parent = stack[stack.length - 1]
        if (parent) {
          if (!(name in parent.obj)) parent.obj[name] = [obj]
          else parent.obj[name].push(obj)
        } else {
          result = { [name]: obj }
        }
      }
    },
    { xmlMode: true, decodeEntities: true, recognizeCDATA: true }
  )
  parser.write(String(xml))
  parser.end()
  return result
}

module.exports.parseString = (xml, cb) => {
  let result
  try {
    result = parse(xml)
  } catch (err) {
    return cb(err)
  }
  if (!result) return cb(new Error('Non-whitespace before first tag.'))
  cb(null, result)
}
