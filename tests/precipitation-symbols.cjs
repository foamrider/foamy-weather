// MET precipitation symbols used by the catalog, icon and sky tests.
function* precipitationSymbols() {
  const endings = ["", "andthunder"].flatMap(thunder =>
    ["", "_day", "_night", "_polartwilight"].map(suffix => ({ thunder, suffix })))
  for (const weight of ["light", "", "heavy"]) {
    for (const precipitation of ["rain", "snow", "sleet"]) {
      for (const showers of ["", "showers"]) {
        for (const { thunder, suffix } of endings) {
          yield { symbol: weight + precipitation + showers + thunder + suffix, precipitation, thunder }
        }
      }
    }
  }
}

module.exports = precipitationSymbols
