# Data dictionary

Generated from `src/db/schema.ts` by `npm run dictionary`. Do not edit by hand.

| Column | Type | Allowed values | Description |
| --- | --- | --- | --- |
| `id` | string |  | Stable, human-readable record id, e.g. `US-2026-0412`. Never reused. |
| `slug` | string |  | URL slug derived from the title. May change if the title changes; the id does not. |
| `title` | string (≤ 110 chars) |  | Factual headline. |
| `summary` | text |  | 2–4 neutral sentences. Markers like [1] refer to the numbered entries in `sources`. |
| `date_start` | date (YYYY-MM-DD) |  | Date the incident happened, or began. |
| `date_end` | date (YYYY-MM-DD) (nullable) |  | Last day, for multi-day events only. |
| `date_precision` | enum | `day`, `month`, `year` | How precisely the date is known. For month precision the day is shown as 01; for year, 01-01. |
| `state_fips` | string (2-digit FIPS) |  | State or territory FIPS code. |
| `state_code` | string (USPS) |  | Two-letter postal code for the state or territory. |
| `county_fips` | string (5-digit FIPS) (nullable) |  | County FIPS code, when known. |
| `city` | string (nullable) |  | City or town. Empty when only the state is known. |
| `lat` | number (nullable) |  | Latitude at the stated location precision. City-level records use the city centroid. |
| `lng` | number (nullable) |  | Longitude at the stated location precision. |
| `map_lat` | number (nullable) |  | Latitude used on the map. For city, neighborhood and state precision this includes a small random offset, stored once, so markers do not stack. Positions are approximate. |
| `map_lng` | number (nullable) |  | Longitude used on the map (see `map_lat`). |
| `location_precision` | enum | `exact_public_place`, `neighborhood`, `city`, `state` | How precisely the location is shown. Private homes are never shown more precisely than the neighborhood. |
| `incident_types` | enum[] | `HOM`, `ASLT`, `THRT`, `HARS`, `VAND`, `ARSN`, `DESC`, `MASS`, `PLOT`, `OFCL`, `SCHL`, `EMPL` | One or more taxonomy codes. See /methodology#taxonomy. |
| `target_type` | enum | `individual`, `multiple_individuals`, `mosque_islamic_center`, `school`, `business`, `home`, `vehicle`, `other` | What was targeted. |
| `target_attributes` | enum[] | `woman_wearing_hijab`, `child`, `student`, `religious_leader`, `arab`, `south_asian`, `black_muslim`, `perceived_muslim` | Attributes of the target, only when a source states them. |
| `severity` | integer 1–5 | `1`, `2`, `3`, `4`, `5` | 1 verbal or written, 2 property, 3 physical threat or attempt, 4 injury, 5 death. |
| `deaths` | integer (nullable) |  | Deaths. Empty when unknown; never zero by default. |
| `injuries` | integer (nullable) |  | Injuries. Empty when unknown; never zero by default. |
| `property_damage` | enum | `yes`, `no`, `unknown` | Whether a source reports property damage. |
| `perpetrator_type` | enum | `individual`, `group`, `organized_extremist_group`, `public_official`, `law_enforcement`, `unknown` | Who is alleged or found to be responsible. |
| `perpetrator_count` | integer (nullable) |  | Number of perpetrators, when a source states it. |
| `perpetrator_names` | string[] |  | Names of people charged and named by authorities or in public court records. Empty otherwise. Anyone not convicted is alleged. |
| `bias_indicators` | enum[] | `slur`, `stated_motive`, `symbol`, `target_selection`, `official_finding`, `hate_crime_charge` | Anti-Muslim elements stated by a source. The project never infers motive. |
| `verification_level` | enum | `V1`, `V2`, `V3` | V3 confirmed by authorities, V2 independently reported, V1 single-source report. Every count on the site includes all three by default, each labelled; the home page also says how many are V2 or V3. |
| `legal_status` | enum | `reported`, `under_investigation`, `suspect_identified`, `arrested`, `charged`, `in_court`, `convicted`, `acquitted`, `dismissed`, `plea_deal`, `deferred`, `sentenced`, `no_arrest`, `suspect_deceased`, `not_prosecuted`, `unknown` | Current stage in the legal status lifecycle. |
| `hate_crime_charged` | enum | `yes`, `no`, `unknown` | Whether a hate-crime or bias-enhancement charge was filed. |
| `agencies_involved` | string[] |  | The investigating agency: police, prosecutors, the FBI, state civil-rights agencies and other agencies investigating or prosecuting the incident, as sources name them. Includes the agencies the legal events name: those the record lists come first, then any other agency a legal event names (`legal_events`, key `agency`), each once, dated by that event. |
| `case_ids` | string[] |  | IDs of court cases tied to this incident. |
| `related_incident_ids` | string[] |  | Other records with the same perpetrator or in the same series. |
| `tags` | string[] |  | Free editorial tags, e.g. campus, election-related. |
| `source_types` | enum[] | `news`, `police`, `prosecutor`, `court_record`, `government`, `advocacy_org`, `academic`, `social_media`, `victim_statement` | Distinct types of the sources cited. |
| `source_count` | integer |  | Number of sources cited. Always at least 1. |
| `sources` | json array | `source_type`: `news`, `police`, `prosecutor`, `court_record`, `government`, `advocacy_org`, `academic`, `social_media`, `victim_statement` | The sources cited. The [1] markers in `summary` refer to `n`. Keys: `n`, `outlet`, `title`, `author`, `url`, `archived_url`, `published_date`, `accessed_date`, `source_type`, `claim_attribution`. |
| `legal_events` | json array | `event_type`: `reported`, `under_investigation`, `finding_under_review`, `finding_hate_crime`, `finding_not_hate_crime`, `suspect_identified`, `arrested`, `charged`, `hate_crime_charge_filed`, `arraignment`, `in_court`, `plea_entered`, `plea_deal`, `trial`, `verdict`, `convicted`, `acquitted`, `dismissed`, `deferred`, `sentenced`, `no_arrest`, `suspect_deceased`, `not_prosecuted`, `civil_suit`, `other` | Dated legal events, the record’s legal timeline: legal steps, and official findings on a bias motive (`finding_hate_crime`, `finding_not_hate_crime`, `finding_under_review`; see `official_finding`). `source_n` is the `n` of the source that reports the event; `case_id` matches an entry in `cases`; `agency` is the agency that took the step or made the statement, as the source names it, or empty. Keys: `date`, `event_type`, `description`, `case_id`, `source_n`, `agency`. |
| `statements` | json array | `statement_type`: `official`, `defense`, `community` | Attributed responses. A `quote` is at most 25 words; `source_n` is the source that reports it. Keys: `speaker`, `speaker_role`, `organization`, `statement_type`, `date`, `quote`, `paraphrase`, `source_n`. |
| `cases` | json array | `case_type`: `criminal`, `civil_rights`, `administrative` | Court cases tied to the incident, listed by id in `case_ids`. `stage` is free text. Keys: `id`, `name`, `court`, `jurisdiction`, `docket_number`, `case_type`, `parties`, `stage`, `next_date`, `courtlistener_url`. |
| `change_log` | json array | `action`: `published`, `updated`, `unpublished` | The public change log, one entry per published change. Keys: `date`, `action`, `note`, `changed_fields`, `revision`. |
| `methodology_version` | string |  | Inclusion-criteria version the record was published under. |
| `is_demo` | boolean |  | True only for fictional development records. Always false in production data. |
| `created_at` | datetime (UTC) |  | When the record was first drafted. |
| `published_at` | datetime (UTC) |  | When the record was first published. |
| `updated_at` | datetime (UTC) |  | When the published record last changed. |
| `auto_published` | boolean |  | True when this version was published automatically by the news scan from news reports, before any editor reviewed it. Such a record is labelled “From news reports; not yet reviewed by an editor.” and names no one. It is published from one news report as a single-source report (V1); the scan adds further reports of the same incident as sources, and with two or more independent news outlets among them the record becomes V2 (independently reported), still labelled. False for every record published after review by an editor (see `single_editor_review`), including a former auto-published record once its reviewed version is published. See /methodology#news-records. |
| `single_editor_review` | boolean |  | True when one editor alone approved and published this version, while the project had a single editor (one-editor mode): they wrote or edited it, or it came from the news scan and no other person edited it. Such a record says “Reviewed and published by one editor.” False for every other record, including those the news scan published by itself (`auto_published`); with two or more editors, no record is published this way. See /methodology#process. |
| `official_finding` | enum | `hate_crime`, `not_hate_crime`, `under_review`, `no_statement` | The official bias finding: what authorities (police, prosecutors, the FBI and the Justice Department, state civil-rights agencies) say about a bias motive, as a source reports it; the project does not judge it. That of the latest event in `legal_events` that states one: an official finding (`finding_hate_crime`, `finding_not_hate_crime`, `finding_under_review`), or a hate-crime charge (`hate_crime_charge_filed`, which is `hate_crime`); latest by `date`, and on one date in the order of the `event_type` values. With no such event, `hate_crime` if `hate_crime_charged` is `yes` or `bias_indicators` includes `official_finding` (a record published before findings were dated), else `no_statement`. Only a statement that it was a hate crime or bias-motivated, or a hate-crime charge, is `hate_crime`; authorities investigating it as a hate crime, or as a possible one, is `under_review`. See /methodology#findings. |
| `official_finding_date` | date (YYYY-MM-DD) (nullable) |  | The date of the legal event that records `official_finding`. Empty for `no_statement`, and for a finding that no dated event records (only `hate_crime_charged` or `bias_indicators` states it). |
| `combined_ids` | string[] |  | Ids of records combined into this one because they described the same incident. Their sources are among this record’s sources, and their addresses redirect to this record. Empty for most records. See /methodology#corrections. |
