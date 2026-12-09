-- The modules extended_replay, s3_export and audit_log_advanced have no feature yet: the plan descriptions say so.
-- Only rows still holding the text seeded by 20261207000000_two_plans are rewritten (an operator's own wording is kept).
UPDATE "billing_products" SET "description" = 'Unlimited projects and AI replay summaries. Extended replay retention and S3 export are planned (coming soon).'
  WHERE "key" = 'premium' AND "kind" = 'plan'
    AND "description" = 'Unlimited projects, AI replay summaries, extended replay retention and S3 export.';
UPDATE "billing_products" SET "description" = 'Everything in Premium plus single sign-on. The advanced audit log is planned (coming soon). Billed per seat, minimum 3.'
  WHERE "key" = 'enterprise' AND "kind" = 'plan'
    AND "description" = 'Everything in Premium plus single sign-on and the advanced audit log. Billed per seat, minimum 3.';
