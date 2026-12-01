module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 's-maxage=15, stale-while-revalidate=30');

  const rawSymbol = String(req.query.symbol || '').trim().toUpperCase();
  if (!rawSymbol) {
    return res.status(400).json({ error: 'Parameter symbol wajib diisi' });
  }

  const symbol = rawSymbol.endsWith('.JK') || rawSymbol.startsWith('^') || rawSymbol.includes('=')
    ? rawSymbol
    : `${rawSymbol}.JK`;

  const interval = req.query.interval === '1m' ? '1m' : '5m';
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=1d&includePrePost=false`;

  try {
    const response = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      }
    });

    if (!response.ok) {
      return res.status(response.status).json({ error: `Yahoo HTTP ${response.status}` });
    }

    const data = await response.json();
    const result = data?.chart?.result?.[0];
    if (!result || !result.meta) {
      return res.status(404).json({ error: 'Data emiten tidak ditemukan' });
    }

    const meta = result.meta;
    const timestamps = result.timestamp || [];
    const quote = result.indicators?.quote?.[0] || {};
    const closes = quote.close || [];
    const volumes = quote.volume || [];

    const series = [];
    for (let i = 0; i < timestamps.length; i++) {
      const c = closes[i];
      if (typeof c === 'number' && !Number.isNaN(c) && c > 0) {
        series.push({
          time: timestamps[i],
          value: c,
          volume: volumes[i] || 0
        });
      }
    }

    const lastPrice = meta.regularMarketPrice || (series.length ? series[series.length - 1].value : 0);
    const prevClose = meta.chartPreviousClose || meta.previousClose || lastPrice;
    const changePct = prevClose > 0 ? ((lastPrice - prevClose) / prevClose) * 100 : 0;

    return res.status(200).json({
      symbol: rawSymbol.replace('.JK', ''),
      price: lastPrice,
      prevClose,
      changePct: Number(changePct.toFixed(2)),
      marketTime: meta.regularMarketTime || 0,
      series
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Gagal mengambil data pasar' });
  }
};
