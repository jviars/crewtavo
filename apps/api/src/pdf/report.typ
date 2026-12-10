// A saved report from Metrics as a PDF (report.ts, services/savedReports.ts): the business's name,
// the report's name and dates, its figures, then its tables. Every word and number comes worked out
// and written as JSON (sys.inputs.data), read as data and shown as words: nothing in it is ever run
// as Typst.

#let d = json(bytes(sys.inputs.data))

#let INK = rgb("#0f2a35")
#let TEXT-2 = rgb("#4e6169")
#let TEXT-3 = rgb("#5f6f76")
#let RULE = rgb("#ecebe6")
#let HEAD = rgb("#c9c8c1")

#set document(title: d.title)
#set text(font: ("Figtree", "Noto Sans"), size: 8.5pt, fill: INK, lang: "en", hyphenate: false)
#set par(leading: 0.5em)
#set page(
  paper: d.paper,
  margin: (x: 0.55in, top: 0.55in, bottom: 0.7in),
  footer: context {
    set text(size: 7.5pt, fill: TEXT-3)
    grid(columns: (1fr, auto), d.footer, [Page #counter(page).display() of #counter(page).final().first()])
  },
)

// The heading: whose, what and when.
#block(below: 16pt, stack(
  spacing: 5pt,
  text(size: 8pt, weight: "semibold", fill: TEXT-3, d.company),
  text(size: 17pt, weight: "bold", d.title),
  text(size: 9.5pt, fill: TEXT-2, d.subtitle),
))

// The figures, up to six to a row, each under a rule.
#if d.stats.len() > 0 {
  block(below: 18pt, grid(
    columns: (1fr,) * calc.min(6, d.stats.len()),
    column-gutter: 12pt,
    row-gutter: 12pt,
    ..d.stats.map(s => block(width: 100%, stroke: (top: 0.6pt + RULE), inset: (top: 7pt), stack(
      spacing: 4pt,
      text(size: 7.5pt, fill: TEXT-3, s.label),
      text(size: 13pt, weight: "semibold", s.value),
      ..if s.note != none and s.note != "" { (text(size: 7.5pt, fill: TEXT-2, s.note),) } else { () },
    ))),
  ))
}

// Each table: its title and count, then its rows (or why there are none).
#for t in d.tables {
  block(breakable: true, below: 18pt)[
    #block(below: 6pt, sticky: true)[
      #text(size: 10.5pt, weight: "semibold", t.title)
      #if t.count != none and t.count != "" { h(6pt); text(size: 8pt, fill: TEXT-3, t.count) }
    ]
    #if t.rows.len() == 0 {
      text(fill: TEXT-3, t.empty)
    } else {
      let n = t.columns.len()
      table(
        columns: t.columns.map(c => if c.num { auto } else { 1fr }),
        align: t.columns.map(c => if c.num { right } else { left }),
        inset: (x: 5pt, y: 4.5pt),
        stroke: (x, y) => if y == 0 { (bottom: 0.7pt + HEAD) } else { (bottom: 0.4pt + RULE) },
        table.header(..t.columns.map(c => text(size: 7.5pt, weight: "semibold", fill: TEXT-2, c.label))),
        ..t.rows.flatten().map(v => [#v]),
      )
    }
    #if t.more != none and t.more != "" { v(4pt); text(size: 7.5pt, fill: TEXT-3, t.more) }
  ]
}
