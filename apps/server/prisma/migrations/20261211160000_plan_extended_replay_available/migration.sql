-- extended_replay now has a feature: the Premium plan description no longer calls it planned.
-- Only the row still holding the text written by 20261210190000_plan_modules_planned is rewritten (an operator's own wording is kept).
UPDATE "billing_products" SET "description" = 'Unlimited projects, AI replay summaries and extended replay retention. S3 export is planned (coming soon).'
  WHERE "key" = 'premium' AND "kind" = 'plan'
    AND "description" = 'Unlimited projects and AI replay summaries. Extended replay retention and S3 export are planned (coming soon).';
