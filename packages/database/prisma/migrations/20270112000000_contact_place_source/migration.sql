-- CR-002 N11: a contact's country and language carry where they came from, as a signal's and a company's do.
ALTER TABLE contacts ADD COLUMN country_source text, ADD COLUMN language_source text;
-- What was stored before follows the intake defaults: the workspace's own system states, a person or a file enters.
UPDATE contacts SET
  country_source = CASE WHEN country IS NULL THEN NULL WHEN first_origin = 'webhook' THEN 'stated' ELSE 'entered' END,
  language_source = CASE WHEN language IS NULL THEN NULL WHEN first_origin = 'webhook' THEN 'stated' ELSE 'entered' END;
ALTER TABLE contacts
  ADD CONSTRAINT contacts_country_source CHECK (country_source IS NULL OR (country_source IN ('stated', 'entered') AND country IS NOT NULL)),
  ADD CONSTRAINT contacts_language_source CHECK (language_source IS NULL OR (language_source IN ('stated', 'entered') AND language IS NOT NULL));

GRANT UPDATE (country_source, language_source) ON contacts TO osp_app;
