-- st_version_gt used to strip every non-digit/non-dot character, so build metadata leaked into the number:
-- "1.2.0 (42)" became 1.2.042 (= 42) and "1.2.0+a1b2c3" became 1.2.0 followed by a hex-derived junk component,
-- which made an old build look newer than the version an issue was resolved in (false "regressed").
-- Now only the leading numeric dotted part is compared, as a (major, minor, patch) triplet:
--   * an optional leading "v"/"V" and surrounding spaces are ignored: "v1.2.3" = "1.2.3"
--   * everything after the dotted number (space, "+build", "-beta.1", "(42)") is ignored; a pre-release does not rank below its release
--   * missing components count as 0 ("1.2" = "1.2.0"); components after the third are ignored ("1.2.0.9" = "1.2.0")
--   * a value with no leading number (git sha, "nightly") cannot be ordered, so it is never "greater": the issue is not reopened
-- numeric instead of bigint: a client-sent release with a huge numeric part must not make the comparison throw.
-- Only the function body changes (same signature and volatility), so no dependent object needs to be touched.
CREATE OR REPLACE FUNCTION st_version_gt(a text, b text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN s.pa IS NULL OR s.pb IS NULL THEN false
    ELSE ARRAY[COALESCE(s.pa[1], '0')::numeric, COALESCE(s.pa[2], '0')::numeric, COALESCE(s.pa[3], '0')::numeric]
       > ARRAY[COALESCE(s.pb[1], '0')::numeric, COALESCE(s.pb[2], '0')::numeric, COALESCE(s.pb[3], '0')::numeric]
  END
  FROM (SELECT
    string_to_array(substring(regexp_replace(btrim(a), '^[vV]', '') from '^[0-9]+(?:[.][0-9]+)*'), '.') AS pa,
    string_to_array(substring(regexp_replace(btrim(b), '^[vV]', '') from '^[0-9]+(?:[.][0-9]+)*'), '.') AS pb
  ) s
$$;
