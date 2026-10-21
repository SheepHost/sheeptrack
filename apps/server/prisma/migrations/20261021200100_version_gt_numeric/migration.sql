-- numeric instead of bigint: a client-sent release with a huge numeric part must not make the comparison throw.
CREATE OR REPLACE FUNCTION st_version_gt(a text, b text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(
    (SELECT array_agg(COALESCE(NULLIF(left(x, 30), ''), '0')::numeric) FROM unnest(string_to_array(regexp_replace(split_part(a, '-', 1), '[^0-9.]', '', 'g'), '.')) x)
    >
    (SELECT array_agg(COALESCE(NULLIF(left(x, 30), ''), '0')::numeric) FROM unnest(string_to_array(regexp_replace(split_part(b, '-', 1), '[^0-9.]', '', 'g'), '.')) x),
    false)
$$;
