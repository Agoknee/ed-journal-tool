import assert from 'node:assert/strict';
import test from 'node:test';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

const T = (minute) => `2026-01-01T00:${String(minute).padStart(2, '0')}:00Z`;

test('commodities: smuggled sales are marked, counted and filtered', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([
      ...sessionStart({ gameVersion: '4.5.0.0' }),
      event('Docked', { StationName: 'Lawful', StationType: 'Coriolis', StarSystem: 'Sol', MarketID: 100 }, T(1)),
      // The game doesn't mark illegal goods when they're bought.
      event('MarketBuy', { MarketID: 100, Type: 'tobacco', Count: 10, BuyPrice: 5_000, TotalCost: 50_000 }, T(2)),
      event('MarketSell', { MarketID: 100, Type: 'gold', Count: 2, SellPrice: 9_000, TotalSale: 18_000, AvgPricePaid: 8_000 }, T(3)),
      event('Undocked', { StationName: 'Lawful', MarketID: 100 }, T(4)),
      event('Docked', { StationName: 'Shady', StationType: 'Outpost', StarSystem: 'Lave', MarketID: 200 }, T(5)),
      event('MarketSell', { MarketID: 200, Type: 'tobacco', Count: 10, SellPrice: 40_000, TotalSale: 400_000, AvgPricePaid: 5_000, IllegalGoods: true, BlackMarket: true }, T(6)),
      event('MarketSell', { MarketID: 200, Type: 'painite', Count: 3, SellPrice: 100_000, TotalSale: 300_000, AvgPricePaid: 0, StolenGoods: true, BlackMarket: true }, T(7)),
      event('Shutdown', {}, T(8)),
    ]);
    await fixture.build();
    const commanderId = fixture.commanderId();

    const { combined } = (await fixture.get(`/api/stats/commodities/totals?commander=${commanderId}`)).body;
    assert.equal(combined.sale_count, 3);
    assert.equal(combined.smuggled_sale_count, 2);
    assert.equal(combined.smuggled_units, 13);
    assert.equal(combined.smuggled_earned, 700_000);
    assert.equal(combined.smuggled_profit, 350_000 + 300_000);
    assert.equal(combined.illegal_units_sold, 10);
    assert.equal(combined.stolen_units_sold, 3);

    const smuggled = (await fixture.get(`/api/stats/commodities/trades?commander=${commanderId}&smuggledOnly=true`)).body.rows;
    assert.deepEqual(
      smuggled.map((trade) => [trade.commodity, trade.is_black_market, trade.is_illegal, trade.is_stolen]).sort(),
      [['painite', 1, 0, 1], ['tobacco', 1, 1, 0]],
      'only the smuggled sales, not the tobacco purchase or the gold sale',
    );
  } finally {
    await fixture.close();
  }
});
