-- Heatmap bins per device: a phone and a desktop lay the same URL out differently, so their clicks cannot share one grid.
-- Rows already there mix both and stay under 'desktop' (the nightly job rebuilds the last two days; see docs/ops.md to
-- rebuild older ones). ADD COLUMN with a constant default does not rewrite the table; the primary key rebuild is the only lock.
ALTER TABLE "heatmap_aggregates" ADD COLUMN "device" TEXT NOT NULL DEFAULT 'desktop';
ALTER TABLE "heatmap_aggregates" DROP CONSTRAINT "heatmap_aggregates_pkey";
ALTER TABLE "heatmap_aggregates" ADD CONSTRAINT "heatmap_aggregates_pkey" PRIMARY KEY ("project_id", "url_pattern", "day", "kind", "device", "x", "y");
