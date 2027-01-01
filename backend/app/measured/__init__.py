"""Figures we measure from published data: hedge ratios, the effect of wind on
price, what outages did to prices, how reliable outage notices are, and the GB
grid.

Each module has plain calculations that take data and return a result, and a
`refresh_*` function that reads the sources and stores the result. Pages only
read stored results, so they answer at once and keep working when a source is
down. Every result carries the dates and the number of cases behind it.
"""
