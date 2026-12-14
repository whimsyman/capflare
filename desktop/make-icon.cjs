const { Resvg } = require('@resvg/resvg-js')
const fs = require('node:fs')

const svg = fs.readFileSync('../web/icon.svg')
const icon = new Resvg(svg, { fitTo: { mode: 'width', value: 1024 } })
fs.mkdirSync('dist', { recursive: true })
fs.writeFileSync('dist/icon.png', icon.render().asPng())
