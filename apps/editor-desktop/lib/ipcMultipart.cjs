function decodeIpcMultipart(entries) {
  if (!Array.isArray(entries)) throw new TypeError('Invalid multipart entries')

  const fields = Object.create(null)
  const files = Object.create(null)
  for (const [name, value] of entries) {
    if (typeof name !== 'string') throw new TypeError('Invalid multipart field name')
    if (typeof value === 'string') {
      // Match the HTTP parser: the last value of a repeated text field wins.
      fields[name] = value
      continue
    }
    if (typeof value?.filename !== 'string' || typeof value.contentType !== 'string' || !(value.bytes instanceof ArrayBuffer)) {
      throw new TypeError('Invalid multipart file')
    }
    const file = { filename: value.filename, contentType: value.contentType, buffer: Buffer.from(value.bytes) }
    const previous = files[name]
    if (Array.isArray(previous)) previous.push(file)
    else files[name] = previous ? [previous, file] : file
  }
  return { fields, files }
}

module.exports = { decodeIpcMultipart }
