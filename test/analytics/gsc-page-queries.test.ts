import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { fetchGscBundle, GSC_TOP_LIMIT } from "../../src/analytics/gsc.js";
import { insertGscTables } from "../../src/store/analytics-rows.js";
import type { GscAnalyticsBundle } from "../../src/types.js";
import { memorySql } from "../store/memory-sql.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function metric(clicks: number) {
  return { clicks, impressions: clicks * 4, ctr: 0.25, position: 2 };
}

describe("Search Console page x query", () => {
  it("stores both keys from a two-dimension row and leaves the other lists alone", async () => {
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { dimensions?: string[] };
      const dimensions = body.dimensions ?? [];
      if (dimensions[0] === "page" && dimensions[1] === "query") {
        assert.equal(dimensions.includes("date"), false);
        return json({
          rows: [
            {
              keys: ["https://example.com/pricing", "pricing plans"],
              ...metric(3),
            },
          ],
        });
      }
      if (dimensions[0] === "query") {
        return json({ rows: [{ keys: ["only query"], ...metric(1) }] });
      }
      if (dimensions[0] === "page") {
        return json({ rows: [{ keys: ["https://example.com/only"], ...metric(1) }] });
      }
      return json({ rows: [] });
    }) as typeof fetch;

    const bundle = await fetchGscBundle({
      token: "token",
      siteUrl: "sc-domain:example.com",
      range: { start: "2026-01-01", end: "2026-01-28" },
    });
    assert.deepEqual(bundle.pageQueries, [
      {
        page: "https://example.com/pricing",
        query: "pricing plans",
        ...metric(3),
      },
    ]);
    assert.deepEqual(
      bundle.topQueries.map((row) => row.query),
      ["only query"],
    );
    assert.deepEqual(
      bundle.topPages.map((row) => row.page),
      ["https://example.com/only"],
    );

    const mem = memorySql();
    await insertGscTables(mem.sql, "run-1", bundle);
    assert.deepEqual(
      mem.rows("engine_analytics_gsc_page_queries").map((row) => ({
        page: row.page,
        query: row.query,
      })),
      [{ page: "https://example.com/pricing", query: "pricing plans" }],
    );
    assert.deepEqual(
      mem.rows("engine_analytics_gsc_queries").map((row) => row.query),
      ["only query"],
    );
    assert.deepEqual(
      mem.rows("engine_analytics_gsc_pages").map((row) => row.page),
      ["https://example.com/only"],
    );
  });

  it("keeps query and page rows when the pair pull is empty", async () => {
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { dimensions?: string[] };
      const dimensions = body.dimensions ?? [];
      if (dimensions[0] === "page" && dimensions[1] === "query") {
        return json({ rows: [] });
      }
      if (dimensions[0] === "query") {
        return json({ rows: [{ keys: ["kept query"], ...metric(2) }] });
      }
      if (dimensions[0] === "page") {
        return json({ rows: [{ keys: ["https://example.com/kept"], ...metric(2) }] });
      }
      return json({ rows: [] });
    }) as typeof fetch;

    const bundle = await fetchGscBundle({
      token: "token",
      siteUrl: "https://example.com/",
      range: { start: "2026-01-01", end: "2026-01-28" },
    });
    assert.deepEqual(bundle.pageQueries, []);
    assert.equal(bundle.topQueries[0]?.query, "kept query");
    assert.equal(bundle.topPages[0]?.page, "https://example.com/kept");

    const mem = memorySql();
    await insertGscTables(mem.sql, "run-empty", bundle);
    assert.equal(mem.rows("engine_analytics_gsc_page_queries").length, 0);
    assert.equal(mem.rows("engine_analytics_gsc_queries").length, 1);
    assert.equal(mem.rows("engine_analytics_gsc_pages").length, 1);
  });

  it("stops the pair insert at GSC_TOP_LIMIT", async () => {
    const pageQueries = Array.from({ length: GSC_TOP_LIMIT + 25 }, (_, index) => ({
      page: `https://example.com/p${index}`,
      query: `q${index}`,
      ...metric(1),
    }));
    const bundle: GscAnalyticsBundle = {
      siteUrl: "sc-domain:example.com",
      daily: [],
      topPages: [],
      topQueries: [],
      pageQueries,
      totals: metric(1),
    };
    const mem = memorySql();
    await insertGscTables(mem.sql, "run-cap", bundle);
    assert.equal(mem.rows("engine_analytics_gsc_page_queries").length, GSC_TOP_LIMIT);
    assert.equal(mem.rows("engine_analytics_gsc_queries").length, 0);
    assert.equal(mem.rows("engine_analytics_gsc_pages").length, 0);
  });
});
