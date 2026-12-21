-- S3 export and the advanced audit log have shipped: the plan descriptions no longer call them planned.
-- Only rows still holding the text of 20261211160000_plan_extended_replay_available and 20261210190000_plan_modules_planned are rewritten
-- (an operator's own wording is kept).
UPDATE "billing_products" SET "description" = 'Unlimited projects, AI replay summaries, extended replay retention and S3 export.'
  WHERE "key" = 'premium' AND "kind" = 'plan'
    AND "description" = 'Unlimited projects, AI replay summaries and extended replay retention. S3 export is planned (coming soon).';
UPDATE "billing_products" SET "description" = 'Everything in Premium plus single sign-on and the advanced audit log. Billed per seat, minimum 3.'
  WHERE "key" = 'enterprise' AND "kind" = 'plan'
    AND "description" = 'Everything in Premium plus single sign-on. The advanced audit log is planned (coming soon). Billed per seat, minimum 3.';
