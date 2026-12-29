-- Replaces a pattern in the texts of a JSON value, however deep, and leaves keys, numbers and its shape alone.
CREATE OR REPLACE FUNCTION "erase_in_json"("value" jsonb, "pattern" text, "replacement" text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  CASE jsonb_typeof("value")
    WHEN 'string' THEN
      RETURN to_jsonb(regexp_replace("value" #>> '{}', "pattern", "replacement", 'g'));
    WHEN 'object' THEN
      RETURN (SELECT coalesce(jsonb_object_agg(entry.key, "erase_in_json"(entry.value, "pattern", "replacement")), '{}'::jsonb)
        FROM jsonb_each("value") entry);
    WHEN 'array' THEN
      RETURN (SELECT coalesce(jsonb_agg("erase_in_json"(item.value, "pattern", "replacement") ORDER BY item.position), '[]'::jsonb)
        FROM jsonb_array_elements("value") WITH ORDINALITY item(value, position));
    ELSE
      RETURN "value";
  END CASE;
END;
$$;
