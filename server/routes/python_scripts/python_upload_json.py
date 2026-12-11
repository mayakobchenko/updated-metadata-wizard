import os
import sys
import json
import re
import time
import requests as rq
from uuid import uuid4

# ── constants ─────────────────────────────────────────────────────────────────

KG_API = 'https://core.kg.ebrains.eu/v3/instances/'
KG_PREFIX = 'https://kg.ebrains.eu/api/instances/'
VOCAB = {"@context": {"@vocab": "https://openminds.om-i.org/props/"}}
V = "https://openminds.om-i.org/props/"
T = "https://openminds.om-i.org/types/"

# ── existence-check reliability ──────────────────────────────────────────────
# These calls decide "does this already exist, or should I create it?" — a
# transient network failure here must NEVER be treated the same as "confirmed
# it doesn't exist", because that leads directly to duplicates (this is
# exactly what happened during a DNS outage: every failed existence check
# silently fell through to creating a brand new SubjectGroup/
# TissueSampleCollection, even when one already existed).
#
# KGLookupError is raised when an existence check could not be completed
# after retries. Callers MUST treat this as "unknown" and skip creating
# anything for that item, reporting an error instead — never fall back to
# "assume not found".


class KGLookupError(Exception):
    pass


def kg_get_with_retry(url, headers, max_retries=3, timeout_seconds=15, not_found_ok=False):
    """
    GET with retries for transient network errors (DNS failures, connection
    resets, timeouts). Raises KGLookupError if every attempt fails, or if the
    server returns a non-2xx response after retries — either way, the caller
    could not get a definitive answer and must not guess. With not_found_ok,
    a 404 is a definitive answer and is returned at once.
    """
    last_error = None
    for attempt in range(1, max_retries + 1):
        try:
            resp = rq.get(url=url, headers=headers, timeout=timeout_seconds)
            if resp.ok or (not_found_ok and resp.status_code == 404):
                return resp
            last_error = f"HTTP {resp.status_code}: {resp.text[:200]}"
        except (rq.exceptions.ConnectionError, rq.exceptions.Timeout) as e:
            last_error = str(e)

        if attempt < max_retries:
            backoff = 2 * attempt  # 2s, 4s, 6s...
            print(
                f"DEBUG KG GET attempt {attempt}/{max_retries} failed ({last_error}) — retrying in {backoff}s",
                file=sys.stderr)
            time.sleep(backoff)

    raise KGLookupError(
        f"KG GET failed after {max_retries} attempts: {last_error} (url: {url})")

# ── argument parsing ──────────────────────────────────────────────────────────


if len(sys.argv) > 1:
    personal_token = sys.argv[1]
    if personal_token in ("null", "undefined") or not personal_token.strip():
        print(json.dumps(
            {"error": "Session expired. Please reload the page."}))
        sys.exit(1)
else:
    print(json.dumps({"error": "No working token provided."}))
    sys.exit(1)

if len(sys.argv) > 2:
    json_file_path = sys.argv[2]
else:
    print(json.dumps({"error": "No metadata JSON file path provided."}))
    sys.exit(2)

# ── load form data ────────────────────────────────────────────────────────────

try:
    with open(json_file_path, 'r') as f:
        data = json.load(f)
except Exception as e:
    print(json.dumps({"error": str(e)}))
    sys.exit(1)

dsv_id = data.get("datasetVersionId", "")
if not dsv_id:
    print(json.dumps({"error": "datasetVersionId is missing from form data"}))
    sys.exit(1)

print(f"DEBUG dsv_id: {dsv_id}", file=sys.stderr)

# ── who is uploading, and can they reach this dataset version? ────────────────
# The token is the submitting person's own. Say whose it is in the log, and stop BEFORE writing anything if
# that account cannot read the DatasetVersion in its space (the KG answers 403/404/500 in that case).


def _token_user(token):
    try:
        import base64
        part = token.split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))
        return claims.get("preferred_username") or claims.get("email") or claims.get("sub") or "unknown"
    except Exception:
        return "unknown"


uploader = _token_user(personal_token)
print(f"DEBUG uploading as: {uploader}", file=sys.stderr)
try:
    _pre = rq.get(f"{KG_API}{dsv_id}/neighbors?stage=IN_PROGRESS",
                  headers={"Authorization": f"Bearer {personal_token}", "accept": "application/json"}, timeout=30)
except Exception as e:
    print(json.dumps({"error": f"The Knowledge Graph could not be reached ({e}). Nothing was written. Please try again later."}))
    sys.exit(1)
print(f"DEBUG preflight GET dataset version → {_pre.status_code}", file=sys.stderr)
if _pre.status_code == 401:
    print(json.dumps({"error": "The Knowledge Graph did not accept the login of the submitting user. Nothing was written. Please log in again."}))
    sys.exit(1)
if _pre.status_code in (403, 404, 500):
    print(json.dumps({
        "error": (f"No access to this dataset version in the Knowledge Graph: the account {uploader} cannot read "
                  f"{dsv_id} in its space collab-d-{dsv_id} (KG answered {_pre.status_code}). Nothing was written. "
                  "Either this account has no write access to the dataset's space, or the dataset version is not registered there. "
                  "Please check the access (the person submitting must be allowed to edit this dataset) and submit again."),
        "detail": _pre.text[:300]}))
    sys.exit(1)

# ── in which space does the dataset version live, and may this account change it there? ─────────────
# Normally in the dataset's collab space. After the curation it can have been moved to another space (e.g. "dataset").
# The form's new items are always written to the collab space; the existing DatasetVersion and Dataset are changed
# where they really are. If that is not allowed, stop NOW, before anything is written (no orphaned items).
EXPECTED_SPACE = f"collab-d-{dsv_id}"
dsv_space = EXPECTED_SPACE
_META_SPACE = "https://core.kg.ebrains.eu/vocab/meta/space"


def instance_space(uuid):
    try:
        r = rq.get(f"{KG_API}{uuid}?stage=IN_PROGRESS",
                   headers={"Authorization": f"Bearer {personal_token}", "accept": "application/json"}, timeout=30)
        if r.ok:
            sp = (r.json().get("data") or {}).get(_META_SPACE)
            return sp if isinstance(sp, str) and sp else None
    except Exception as e:
        print(f"DEBUG could not read the space of {uuid}: {e}", file=sys.stderr)
    return None


dsv_space = instance_space(dsv_id) or EXPECTED_SPACE
print(f"DEBUG dataset version is in space {dsv_space}", file=sys.stderr)
if dsv_space != EXPECTED_SPACE:
    try:
        _probe = rq.patch(f"{KG_API}{dsv_id}?space={dsv_space}",
                          headers={"accept": "*/*", "Authorization": f"Bearer {personal_token}",
                                   "Content-Type": "application/json; charset=utf-8"},
                          data=json.dumps({**VOCAB, "@type": ["https://openminds.om-i.org/types/DatasetVersion"]}), timeout=30)
        _probe_status = _probe.status_code
    except Exception as e:
        _probe_status = f"no answer ({e})"
    print(f"DEBUG probe: change of the dataset version in space {dsv_space} → {_probe_status}", file=sys.stderr)
    if _probe_status != 200:
        print(json.dumps({
            "error": (f"The dataset version is in the Knowledge Graph space \"{dsv_space}\", not in its collab space "
                      f"\"{EXPECTED_SPACE}\" (it has probably been moved there by the curation). The account {uploader} "
                      f"is not allowed to change it there (KG answered {_probe_status}). Nothing was written. "
                      "A curator with write access to that space has to change it in the KG editor, or the dataset "
                      "version has to be made editable in its collab space again."),
            "kind": "no_write_access", "space": dsv_space, "uploader": uploader, "status": _probe_status}))
        sys.exit(1)

# ── load persons list ─────────────────────────────────────────────────────────

_script_dir = os.path.dirname(os.path.abspath(__file__))
_routes_dir = os.path.dirname(_script_dir)
_server_dir = os.path.dirname(_routes_dir)
_persons_path = os.path.join(
    _server_dir, 'data', 'kg-instances', 'Person.json')

try:
    with open(_persons_path, 'r', encoding='utf-8') as _f:
        _persons_list = json.load(_f)
    print(f"DEBUG loaded {len(_persons_list)} persons", file=sys.stderr)
except Exception as e:
    _persons_list = []
    print(f"DEBUG could not load Person.json: {e}", file=sys.stderr)

# ── load ORCID list ───────────────────────────────────────────────────────────

_orcid_path = os.path.join(_server_dir, 'data', 'kg-instances', 'ORCID.json')

try:
    with open(_orcid_path, 'r', encoding='utf-8') as _f:
        _orcid_list = json.load(_f)
    print(f"DEBUG loaded {len(_orcid_list)} ORCID entries", file=sys.stderr)
except Exception as e:
    _orcid_list = []
    print(f"DEBUG could not load ORCID.json: {e}", file=sys.stderr)

# ── load the organisations of the common space ───────────────────────────────

_org_path = os.path.join(_server_dir, 'data', 'kg-instances', 'Organization.json')

try:
    with open(_org_path, 'r', encoding='utf-8') as _f:
        _org_list = json.load(_f)
    print(f"DEBUG loaded {len(_org_list)} organisations", file=sys.stderr)
except Exception as e:
    _org_list = []
    print(f"DEBUG could not load Organization.json: {e}", file=sys.stderr)


def find_common_organization(name, orgs):
    """
    The organisation of the common space whose full name equals `name` (ignoring case and
    surrounding spaces), as its KG URL; None if there is none. The form's list uses the same
    rule, so what was picked there is what is linked here, and nothing is created twice.
    """
    wanted = (name or "").strip().lower()
    if not wanted:
        return None
    for o in orgs or []:
        full = o.get("fullName")
        if isinstance(full, str) and full.strip().lower() == wanted and o.get("uuid"):
            return o["uuid"]
    return None


# ── KG helpers ────────────────────────────────────────────────────────────────


_writes = {"ok": 0, "failed": 0}


def KG_patch(entry_id, attr, space=None, create_attr=None, create_if_missing=True):
    """
    PATCH `attr` onto the instance `entry_id` in `space` (default: the
    dataset's collab space). On a 404 the instance is created with that id,
    from `create_attr` when given (the full node, when `attr` leaves out
    properties that only a new instance gets), else from `attr`. With
    create_if_missing False the 404 is reported instead.
    """
    use_space = space or EXPECTED_SPACE
    try:
        payload = {**VOCAB, **attr}
        headers = {
            "accept":        "*/*",
            "Authorization": "Bearer " + personal_token,
            "Content-Type":  "application/json; charset=utf-8"
        }
        instance_uuid = entry_id.split("/")[-1]
        url = f'{KG_API}{instance_uuid}?space={use_space}'
        resp = rq.patch(url=url, headers=headers,
                        data=json.dumps(payload, indent=4))
        print(f"DEBUG PATCH {url} → {resp.status_code}", file=sys.stderr)

        if resp.status_code == 404 and create_if_missing:
            print(f"DEBUG PATCH 404 — instance not found, trying POST",
                  file=sys.stderr)
            create_payload = {**VOCAB, **create_attr} if create_attr is not None else payload
            resp = rq.post(url=url, headers=headers,
                           data=json.dumps(create_payload, indent=4))
            print(
                f"DEBUG POST (fallback) {url} → {resp.status_code}", file=sys.stderr)

        if not resp.ok:
            print(f"DEBUG body: {resp.text[:300]}", file=sys.stderr)
            _writes["failed"] += 1
            return {"error": f"KG returned {resp.status_code}", "detail": resp.text,
                    "status": resp.status_code, "space": use_space, "instance": instance_uuid}
        _writes["ok"] += 1
        return {"patched": entry_id, "status": resp.status_code}
    except Exception as e:
        _writes["failed"] += 1
        return {"error": str(e)}


def KG_post(instance_id, attr):
    try:
        payload = {**VOCAB, **attr}
        headers = {
            "accept":        "*/*",
            "Authorization": "Bearer " + personal_token,
            "Content-Type":  "application/json; charset=utf-8"
        }
        url = f'{KG_API}{instance_id}?space=collab-d-{dsv_id}'
        resp = rq.post(url=url, headers=headers,
                       data=json.dumps(payload, indent=4))
        if resp.status_code == 409:
            resp = rq.patch(url=url, headers=headers,
                            data=json.dumps(payload, indent=4))
        print(f"DEBUG POST {url} → {resp.status_code}", file=sys.stderr)
        if not resp.ok:
            print(f"DEBUG body: {resp.text[:300]}", file=sys.stderr)
            _writes["failed"] += 1
            return {"error": f"KG returned {resp.status_code}", "detail": resp.text,
                    "status": resp.status_code, "space": f"collab-d-{dsv_id}", "instance": instance_id}
        _writes["ok"] += 1
        return {"created": instance_id, "status": resp.status_code}
    except Exception as e:
        _writes["failed"] += 1
        return {"error": str(e)}

# ── string helpers ────────────────────────────────────────────────────────────


def safe_trim(v):
    if isinstance(v, str):
        return v.strip()
    return v


def nonempty(v):
    s = safe_trim(v or "")
    return s if s else None


def normalize_numeric_value(raw):
    """
    Normalizes a user-entered numeric string for the KG: converts a comma
    decimal separator (common in Norwegian/European input, e.g. "2,3") to a
    dot ("2.3"). openMINDS' QuantitativeValue.value is typed as an XSD
    decimal/float underneath, and XSD numeric literal syntax requires a
    dot — a comma isn't valid there, so a value like "2,3" was being
    silently rejected by the KG's schema validation for that one property,
    while "2.4" (already dot-separated) passed through fine. Returns the
    normalized string, or the original value unchanged if it still doesn't
    look like a valid number after normalizing (so we don't silently mangle
    something unexpected — the KG's own validation will surface that case
    instead, same as it always has).
    """
    s = nonempty(raw)
    if not s:
        return raw
    normalized = s.replace(",", ".")
    try:
        float(normalized)
        return normalized
    except (ValueError, TypeError):
        return raw


def as_id_list(values):
    if not values:
        return []
    if isinstance(values, str):
        return [{"@id": values}] if values.strip() else []
    if isinstance(values, list):
        flat = []
        for v in values:
            if isinstance(v, list):
                flat.extend(v)
            elif isinstance(v, str) and v.strip():
                flat.append(v.strip())
        return [{"@id": v} for v in flat if v]
    return []

# ── species/strain helpers ────────────────────────────────────────────────────


def apply_strain_species(node, strain_val, species_val):
    strain = nonempty(strain_val)
    species = nonempty(species_val)
    print(f"DEBUG strain={strain!r} species={species!r}", file=sys.stderr)
    if strain:
        node["species"] = {"@id": strain}
        print(
            f"DEBUG → writing strain into species field: {strain}", file=sys.stderr)
    elif species:
        node["species"] = [{"@id": species}]
        print(f"DEBUG → writing species: {species}", file=sys.stderr)
    else:
        print(f"DEBUG → neither strain nor species present", file=sys.stderr)


def apply_strain_species_group(node, subjects_or_samples):
    ids_for_species_field = set()
    for s in subjects_or_samples:
        strain = nonempty(s.get("strain",  ""))
        species = nonempty(s.get("species", ""))
        if strain:
            ids_for_species_field.add(strain)
        elif species:
            ids_for_species_field.add(species)
    node["species"] = [{"@id": i} for i in ids_for_species_field]
    print(
        f"DEBUG group/collection species field: {list(ids_for_species_field)}", file=sys.stderr)

# ── ORCID helpers ─────────────────────────────────────────────────────────────


def normalize_orcid(orcid_val):
    """https://orcid.org/xxxx-xxxx-xxxx-xxxx for what a person typed: spaces, http/https, www, no scheme, no dashes, x."""
    orc = nonempty(orcid_val)
    if not orc:
        return None
    orc = re.sub(r"[\s\u00a0\u200b]+", " ", str(orc)).strip()
    m = re.match(r"^(?:(?:https?://)?(?:www\.)?orcid\.org/)?(\d{4})[-\s]?(\d{4})[-\s]?(\d{4})[-\s]?(\d{3}[\dXx])$", orc, re.I)
    if m:
        return f"https://orcid.org/{m.group(1)}-{m.group(2)}-{m.group(3)}-{m.group(4).upper()}"
    if orc.startswith("https://orcid.org/"):
        return orc
    if orc.startswith("http://orcid.org/"):
        return orc.replace("http://", "https://")
    return f"https://orcid.org/{orc}"


"""
def create_orcid_instance(orcid_url):
    orc = normalize_orcid(orcid_url)
    if not orc:
        return None

    # check ORCID.json first
    for entry in _orcid_list:
        if nonempty(entry.get('identifier', '')) == orc:
            print(
                f"DEBUG found existing ORCID in common space: {entry['uuid']}", file=sys.stderr)
            return entry['uuid']

    # create in common space
    orcid_uuid = str(uuid4())
    orcid_node = {"@type": [f"{T}ORCID"], "identifier": orc}
    print(
        f"DEBUG creating ORCID instance in common space for {orc}", file=sys.stderr)
    try:
        payload = {**VOCAB, **orcid_node}
        headers = {
            "accept":        "*/*",
            "Authorization": "Bearer " + personal_token,
            "Content-Type":  "application/json; charset=utf-8"
        }
        url = f'{KG_API}{orcid_uuid}?space=common'
        resp = rq.post(url=url, headers=headers,
                       data=json.dumps(payload, indent=4))
        print(
            f"DEBUG POST ORCID to common space {url} → {resp.status_code}", file=sys.stderr)
        if not resp.ok:
            print(
                f"DEBUG FAILED to create ORCID: {resp.text[:200]}", file=sys.stderr)
            return None
        orcid_kg_url = KG_PREFIX + orcid_uuid
        print(f"DEBUG new ORCID instance → {orcid_kg_url}", file=sys.stderr)
        return orcid_kg_url
    except Exception as e:
        print(f"DEBUG error creating ORCID: {e}", file=sys.stderr)
        return None
"""


def find_orcid_in_collab(orc):
    """
    Search the collab space for an existing ORCID instance matching `orc`.
    Returns the @id if found, None if the search completed and genuinely
    found nothing. Raises KGLookupError if the search could not be
    completed — callers must not treat that the same as "not found".
    """
    headers = {"accept": "*/*", "Authorization": "Bearer " + personal_token}
    from_offset = 0
    page_size = 100
    vocab_ident = f"{V}identifier"
    while True:
        url = (
            f"https://core.kg.ebrains.eu/v3/instances"
            f"?stage=IN_PROGRESS"
            f"&space=collab-d-{dsv_id}"
            f"&type=https://openminds.om-i.org/types/ORCID"
            f"&size={page_size}&from={from_offset}"
        )
        # raises KGLookupError on failure
        resp = kg_get_with_retry(url, headers)
        items = resp.json().get("data", [])
        for item in items:
            item_orc = item.get(vocab_ident, "")
            if isinstance(item_orc, str) and item_orc.lower() == orc.lower():
                print(
                    f"DEBUG found existing ORCID in collab space: {item['@id']}", file=sys.stderr)
                return item["@id"]
        if len(items) < page_size:
            return None  # genuinely confirmed: paged through everything, not found
        from_offset += page_size


def create_orcid_instance(orcid_url):
    """
    Find or create an ORCID instance and return its KG URL.
    Search order:
      1. ORCID.json (common space, already fetched)
      2. collab space (IN_PROGRESS) — check before creating to avoid duplicates
      3. Create new in collab space

    If step 2 can't be completed (KGLookupError), this returns None rather
    than falling through to step 3 — creating an ORCID record without being
    sure one doesn't already exist risks a duplicate identifier node. The
    caller (create_person) already handles a None return gracefully: the
    Person just gets created without an ORCID link this run, which is a far
    smaller problem than a duplicate.
    """
    orc = normalize_orcid(orcid_url)
    if not orc:
        return None

    # ── 1. check ORCID.json (common space) ───────────────────────────────────
    for entry in _orcid_list:
        if nonempty(entry.get('identifier', '')) == orc:
            print(
                f"DEBUG found existing ORCID in common space: {entry['uuid']}", file=sys.stderr)
            return entry['uuid']

    # ── 2. check collab space to avoid duplicates on re-submission ───────────
    try:
        existing = find_orcid_in_collab(orc)
        if existing:
            return existing
    except KGLookupError as e:
        print(
            f"DEBUG could not confirm whether ORCID '{orc}' already exists in collab space — "
            f"NOT creating, to avoid a duplicate: {e}", file=sys.stderr)
        return None

    # ── 3. not found anywhere — create in collab space ────────────────────────
    orcid_uuid = str(uuid4())
    orcid_node = {"@type": [f"{T}ORCID"], "identifier": orc}

    print(
        f"DEBUG creating ORCID instance in collab space for {orc}", file=sys.stderr)
    try:
        payload = {**VOCAB, **orcid_node}
        headers = {
            "accept":        "*/*",
            "Authorization": "Bearer " + personal_token,
            "Content-Type":  "application/json; charset=utf-8"
        }
        # ── POST to collab space──────────────────────────────────
        url = f'{KG_API}{orcid_uuid}?space=collab-d-{dsv_id}'
        resp = rq.post(url=url, headers=headers,
                       data=json.dumps(payload, indent=4))
        print(
            f"DEBUG POST ORCID to collab space → {resp.status_code}", file=sys.stderr)

        if not resp.ok:
            print(
                f"DEBUG FAILED to create ORCID in collab space: {resp.text[:200]}", file=sys.stderr)
            return None

        orcid_kg_url = KG_PREFIX + orcid_uuid
        print(
            f"DEBUG new ORCID instance in collab space → {orcid_kg_url}", file=sys.stderr)
        return orcid_kg_url

    except Exception as e:
        print(f"DEBUG error creating ORCID instance: {e}", file=sys.stderr)
        return None

# ── person helpers ────────────────────────────────────────────────────────────


def find_person_uuid(first_name, family_name, orcid=None):
    fn = nonempty(first_name) or ""
    fam = nonempty(family_name) or ""
    orc = normalize_orcid(orcid)

    if orc:
        for p in _persons_list:
            p_orc = normalize_orcid(p.get('orcid', '')) or ""
            if p_orc.lower() == orc.lower():
                print(
                    f"DEBUG person found by ORCID: {p.get('givenName')} {p.get('familyName')} → {p['uuid']}", file=sys.stderr)
                return p['uuid']
        print(f"DEBUG ORCID '{orc}' not found, trying name", file=sys.stderr)

    if fn or fam:
        for p in _persons_list:
            p_given = nonempty(p.get('givenName',  '')) or ""
            p_family = nonempty(p.get('familyName', '')) or ""
            if p_given.lower() == fn.lower() and p_family.lower() == fam.lower():
                print(
                    f"DEBUG person found by name: {p.get('givenName')} {p.get('familyName')} → {p['uuid']}", file=sys.stderr)
                return p['uuid']

    print(
        f"DEBUG person NOT found: '{fn}' '{fam}' orcid='{orc}'", file=sys.stderr)
    return None


def create_person(first_name, family_name, orcid=None):
    person_uuid = str(uuid4())
    person_node = {
        "@type":      [f"{T}Person"],
        "givenName":  safe_trim(first_name or ""),
        "familyName": safe_trim(family_name or ""),
    }
    orc = normalize_orcid(orcid)
    if orc:
        orcid_instance_url = create_orcid_instance(orc)
        if orcid_instance_url:
            person_node["digitalIdentifier"] = [{"@id": orcid_instance_url}]
            print(
                f"DEBUG linking ORCID instance {orcid_instance_url} to new Person", file=sys.stderr)
        else:
            print(
                f"DEBUG could not create ORCID — Person created without ORCID", file=sys.stderr)

    print(
        f"DEBUG creating new Person: {first_name} {family_name}", file=sys.stderr)
    result = KG_post(person_uuid, person_node)
    if isinstance(result, dict) and "error" in result:
        print(
            f"DEBUG FAILED to create Person: {first_name} {family_name} → {result}", file=sys.stderr)
        return None
    person_url = KG_PREFIX + person_uuid
    print(f"DEBUG new Person → {person_url}", file=sys.stderr)
    return person_url


def check_person_exists_in_collab(first_name, family_name, orcid=None):
    headers = {"accept": "*/*", "Authorization": "Bearer " + personal_token}
    from_offset = 0
    page_size = 100
    while True:
        url = (
            f"https://core.kg.ebrains.eu/v3/instances"
            f"?stage=IN_PROGRESS&space=collab-d-{dsv_id}"
            f"&type=https://openminds.om-i.org/types/Person"
            f"&size={page_size}&from={from_offset}"
        )
        # raises KGLookupError on failure
        resp = kg_get_with_retry(url, headers)
        items = resp.json().get("data", [])
        orc = normalize_orcid(orcid)
        for item in items:
            if orc:
                item_ids = item.get(f"{V}digitalIdentifier", [])
                if isinstance(item_ids, dict):
                    item_ids = [item_ids]
                for ident in item_ids:
                    if isinstance(ident, dict) and ident.get("@id", "").lower() == orc.lower():
                        print(
                            f"DEBUG found existing Person in collab by ORCID: {item['@id']}", file=sys.stderr)
                        return item["@id"]
            item_given = item.get(f"{V}givenName",  "") or ""
            item_family = item.get(f"{V}familyName", "") or ""
            fn = nonempty(first_name) or ""
            fam = nonempty(family_name) or ""
            if fn and fam and item_given.lower() == fn.lower() and item_family.lower() == fam.lower():
                print(
                    f"DEBUG found existing Person in collab by name: {item['@id']}", file=sys.stderr)
                return item["@id"]
        if len(items) < page_size:
            return None  # genuinely confirmed: paged through everything, not found
        from_offset += page_size


def ensure_person_has_orcid(person_url, orcid_url):
    orc = normalize_orcid(orcid_url)
    if not orc:
        return
    try:
        person_uuid = person_url.split('/')[-1]
        headers = {"accept": "*/*",
                   "Authorization": "Bearer " + personal_token}
        resp = rq.get(
            f"https://core.kg.ebrains.eu/v3/instances/{person_uuid}?stage=IN_PROGRESS", headers=headers)
        if not resp.ok:
            return
        person_data = resp.json().get("data", {})
        existing_orcid_ids = person_data.get(f"{V}digitalIdentifier", [])
        if isinstance(existing_orcid_ids, dict):
            existing_orcid_ids = [existing_orcid_ids]
        if existing_orcid_ids:
            print(
                f"DEBUG Person {person_uuid} already has digitalIdentifier — skipping ORCID update", file=sys.stderr)
            return
        print(
            f"DEBUG Person {person_uuid} has no ORCID — creating and linking {orc}", file=sys.stderr)
        orcid_instance_url = create_orcid_instance(orc)
        if not orcid_instance_url:
            return
        patch_payload = {**VOCAB, "@type": [f"{T}Person"],
                         "digitalIdentifier": [{"@id": orcid_instance_url}]}
        patch_resp = rq.patch(
            f"{KG_API}{person_uuid}?space=collab-d-{dsv_id}",
            headers={**headers, "Content-Type": "application/json; charset=utf-8"},
            data=json.dumps(patch_payload, indent=4)
        )
        print(
            f"DEBUG PATCH Person ORCID → {patch_resp.status_code}", file=sys.stderr)
    except Exception as e:
        print(f"DEBUG ensure_person_has_orcid error: {e}", file=sys.stderr)


def get_instance(instance_uuid):
    """
    The KG payload of one instance (IN_PROGRESS stage), or None if the KG
    answers 404. Raises KGLookupError if the KG could not be asked.
    """
    headers = {"accept": "application/json", "Authorization": "Bearer " + personal_token}
    resp = kg_get_with_retry(f"{KG_API}{instance_uuid}?stage=IN_PROGRESS", headers, not_found_ok=True)
    if resp.status_code == 404:
        return None
    return resp.json().get("data") or {}


def person_by_kg_id(kg_id):
    """The URL of the Person instance a form entry was loaded from (its kgId), when that instance still exists and is a
    Person; None otherwise (then the person is looked up by name and ORCID as before). Raises KGLookupError if the KG
    could not be asked."""
    if not (isinstance(kg_id, str) and kg_id.startswith(KG_PREFIX)):
        return None
    payload = get_instance(kg_id.split("/")[-1])
    types = (payload or {}).get("@type") or []
    types = types if isinstance(types, list) else [types]
    return kg_id if any(str(t).endswith("/Person") for t in types) else None


def resolve_person(first_name, family_name, orcid=None, create_if_missing=True, kg_id=None):
    """
    A person that carries the kgId of its KG instance is that instance (a curator may have corrected the name there);
    only a person without a (valid) kgId is looked up by name / ORCID and created if it is not found.

    Raises KGLookupError if the collab-space existence check could not be
    completed — callers MUST catch this and skip, not treat it as "not
    found", since falling through to create_person() here would create a
    duplicate Person if one already existed but just couldn't be confirmed.
    """
    by_id = person_by_kg_id(kg_id)
    if by_id:
        return by_id
    url = find_person_uuid(first_name, family_name, orcid)
    if url:
        return url
    collab_url = check_person_exists_in_collab(first_name, family_name, orcid)
    if collab_url:
        print(
            f"DEBUG person found in collab space: {collab_url}", file=sys.stderr)
        if nonempty(orcid):
            ensure_person_has_orcid(collab_url, orcid)
        return collab_url
    if create_if_missing and (nonempty(first_name) or nonempty(family_name)):
        return create_person(first_name, family_name, orcid)
    return None


# ── organization (copyright holder) ────────────────────────────────────────────

def find_organization_in_collab(name):
    """
    Search the collab space for an existing Organization matching `name`.
    Returns the @id if found, None if genuinely not found. Raises
    KGLookupError if the search could not be completed.
    """
    headers = {"accept": "*/*", "Authorization": "Bearer " + personal_token}
    from_offset = 0
    page_size = 100
    vocab_name = f"{V}fullName"
    vocab_name_legacy = f"{V}name"     # older uploads wrote the name here, where the KG editor does not show it
    while True:
        url = (
            f"https://core.kg.ebrains.eu/v3/instances"
            f"?stage=IN_PROGRESS&space=collab-d-{dsv_id}"
            f"&type={T}Organization"
            f"&size={page_size}&from={from_offset}"
        )
        # raises KGLookupError on failure
        resp = kg_get_with_retry(url, headers)
        items = resp.json().get("data", [])
        for item in items:
            item_name = item.get(vocab_name, "") or ""
            legacy_name = item.get(vocab_name_legacy, "") or ""
            for candidate in (item_name, legacy_name):
                if isinstance(candidate, str) and candidate.strip().lower() == name.strip().lower():
                    print(
                        f"DEBUG found existing Organization '{name}' → {item['@id']}", file=sys.stderr)
                    if not item_name or not (item.get(f"{V}shortName") or ""):
                        # repair: the KG editor labels an organisation by its shortName and shows fullName
                        fix = KG_patch(item["@id"], {"@type": [f"{T}Organization"],
                                                      "fullName": name.strip(), "shortName": name.strip()})
                        print(f"DEBUG added fullName/shortName to existing Organization → {fix}",
                              file=sys.stderr)
                    return item["@id"]
        if len(items) < page_size:
            return None
        from_offset += page_size


def find_or_create_organization(name):
    """
    Find-or-create an Organization by name. Returns the KG URL, or None if
    `name` is empty or the lookup couldn't be confirmed (fail-closed — never
    falls through to create if the existence check itself failed).
    """
    name = nonempty(name)
    if not name:
        return None
    common = find_common_organization(name, _org_list)
    if common:
        print(f"DEBUG organisation '{name}' is in the common space → {common}", file=sys.stderr)
        return common
    try:
        existing = find_organization_in_collab(name)
    except KGLookupError as e:
        print(f"DEBUG could not confirm whether Organization '{name}' already exists — "
              f"NOT creating, to avoid a duplicate: {e}", file=sys.stderr)
        return None
    if existing:
        return existing

    org_uuid = str(uuid4())
    org_node = {"@type": [f"{T}Organization"], "fullName": name, "shortName": name}
    print(f"DEBUG creating new Organization '{name}'", file=sys.stderr)
    result = KG_post(org_uuid, org_node)
    if isinstance(result, dict) and "error" in result:
        print(
            f"DEBUG FAILED to create Organization '{name}': {result}", file=sys.stderr)
        return None
    return KG_PREFIX + org_uuid


# ── DOI (related publications) ──────────────────────────────────────────────

def find_doi_in_collab(doi_iri):
    """
    Search the collab space for an existing DOI instance matching doi_iri.
    Returns the @id if found, None if genuinely not found. Raises
    KGLookupError if the search could not be completed.
    """
    headers = {"accept": "*/*", "Authorization": "Bearer " + personal_token}
    from_offset = 0
    page_size = 100
    vocab_ident = f"{V}identifier"
    while True:
        url = (
            f"https://core.kg.ebrains.eu/v3/instances"
            f"?stage=IN_PROGRESS&space=collab-d-{dsv_id}"
            f"&type={T}DOI"
            f"&size={page_size}&from={from_offset}"
        )
        # raises KGLookupError on failure
        resp = kg_get_with_retry(url, headers)
        items = resp.json().get("data", [])
        for item in items:
            item_ident = item.get(vocab_ident, "") or ""
            if isinstance(item_ident, str) and item_ident.strip().lower() == doi_iri.strip().lower():
                print(
                    f"DEBUG found existing DOI '{doi_iri}' → {item['@id']}", file=sys.stderr)
                return item["@id"]
        if len(items) < page_size:
            return None
        from_offset += page_size


def normalize_doi(raw):
    """Return a proper 'https://doi.org/...' IRI, or None if raw is empty."""
    s = nonempty(raw)
    if not s:
        return None
    if s.startswith("https://doi.org/") or s.startswith("http://doi.org/"):
        return s.replace("http://doi.org/", "https://doi.org/")
    if s.lower().startswith("doi:"):
        s = s[4:].strip()
    return f"https://doi.org/{s}"


def normalize_homepage(raw):
    """
    Return a well-formed homepage IRI, or None if empty or clearly not a
    usable URL. The wizard form validates this client-side, but this is a
    server-side safety net for older saved data or a direct JSON import
    that bypassed the form — openMINDS' `homepage` property requires a
    proper IRI (with scheme), not a bare domain like "example.com".
    """
    s = nonempty(raw)
    if not s:
        return None
    if re.search(r"\s", s):
        print(
            f"DEBUG homepage '{raw}' contains whitespace — not a valid URL, omitting", file=sys.stderr)
        return None
    if not re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*://", s):
        # no scheme present — assume https, matching how users usually type
        # domains without one (e.g. "example.com")
        s = f"https://{s}"
    # must be scheme:// followed by at least one non-whitespace char, and
    # nothing else after — a full match, not just a prefix match
    if re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*://\S+$", s):
        return s
    print(
        f"DEBUG homepage '{raw}' does not look like a usable URL — omitting", file=sys.stderr)
    return None


def find_or_create_doi(raw_doi):
    """
    Find-or-create a DOI instance for a given raw DOI string/IRI. Returns
    the KG URL, or None if empty or the lookup couldn't be confirmed
    (fail-closed).
    """
    doi_iri = normalize_doi(raw_doi)
    if not doi_iri:
        return None
    try:
        existing = find_doi_in_collab(doi_iri)
    except KGLookupError as e:
        print(f"DEBUG could not confirm whether DOI '{doi_iri}' already exists — "
              f"NOT creating, to avoid a duplicate: {e}", file=sys.stderr)
        return None
    if existing:
        return existing

    doi_uuid = str(uuid4())
    doi_node = {"@type": [f"{T}DOI"], "identifier": doi_iri}
    print(f"DEBUG creating new DOI '{doi_iri}'", file=sys.stderr)
    result = KG_post(doi_uuid, doi_node)
    if isinstance(result, dict) and "error" in result:
        print(
            f"DEBUG FAILED to create DOI '{doi_iri}': {result}", file=sys.stderr)
        return None
    return KG_PREFIX + doi_uuid

# ── extract dataset fields ────────────────────────────────────────────────────


dsv_title = safe_trim(data.get("dataset1", {}).get("dataTitle",    ""))
dsv_short_title = safe_trim(data.get("dataset1", {}).get("shortTitle",   ""))
# the description of the dataset in the KG is the Summary written in the Data Descriptor; the text from the
# intake form (briefSummary, no longer shown in the wizard) is only the fallback
brief_summary = safe_trim(data.get("dataDescriptor", {}).get("summary", "")) or safe_trim(data.get("dataset1", {}).get("briefSummary", ""))
license_id = safe_trim(data.get("dataset1", {}).get("license",      ""))
embargo = data.get("dataset1", {}).get("embargo", False)
embargo_date = data.get("dataset1", {}).get("embargoDate") if embargo else None
homepage = normalize_homepage(data.get("dataset2", {}).get("homePage", ""))

data_type_list = data.get("dataset1", {}).get("optionsData", [])
if isinstance(data_type_list, str):
    data_type_list = [data_type_list]

support_channels = [
    safe_trim(chan.get("newChannel", ""))
    for chan in data.get("dataset2", {}).get("supportChannels", [])
    if nonempty(chan.get("newChannel", ""))
]

experiments = data.get("experiments", {})
experimental_approach = experiments.get("experimentalApproach", [])
techniques = experiments.get("techniques",        [])
preparation_types = experiments.get("preparationTypes",  [])
study_targets = experiments.get("studyTargets",      [])

# Declared here (rather than right before its first heavy use further down)
# because author/custodian resolution below can now append error entries to
# it directly when a KG lookup can't be confirmed.
results = []

def order_authors(author_slots, custodian_url, position):
    """
    author_slots: [(index in the form's author list, URL)]. The data custodian is an author
    as well: slotted in at `position` (counted from 1 over the whole author list, default 1).
    A person who appears twice is listed once, at the custodian's place.
    """
    urls = [(i, u) for i, u in author_slots if isinstance(u, str) and u.startswith("http")]
    if not (custodian_url and isinstance(custodian_url, str) and custodian_url.startswith("http")):
        return [u for _, u in urls]
    try:
        pos = max(int(position or 1), 1)
    except (TypeError, ValueError):
        pos = 1
    rest = [(i, u) for i, u in urls if u != custodian_url]
    before = [u for i, u in rest if i < pos - 1]
    after = [u for i, u in rest if i >= pos - 1]
    return before + [custodian_url] + after


# ── resolve authors ───────────────────────────────────────────────────────────

author_ids = []
author_slots = []   # (position in the form's author list, URL) — the data custodian is slotted in below
for author_idx, entry in enumerate(data.get("contribution", {}).get("authors", [])):
    selected = nonempty(entry.get("selectedAuthor", ""))
    if selected:
        author_ids.append(selected)
        author_slots.append((author_idx, selected))
    elif entry.get("isCustom"):
        try:
            person_url = resolve_person(
                entry.get("firstName", ""),
                entry.get("lastName",  ""),
                normalize_orcid(entry.get("orcid", "")),
                create_if_missing=True,
                kg_id=entry.get("kgId"),
            )
        except KGLookupError as e:
            author_name = f"{entry.get('firstName', '')} {entry.get('lastName', '')}".strip(
            )
            print(
                f"DEBUG could not resolve author '{author_name}' due to a KG connectivity "
                f"issue — skipped to avoid creating a duplicate Person: {e}", file=sys.stderr)
            results.append({"author": {
                "error": f"Could not verify author '{author_name}' due to a KG connectivity "
                         f"issue — skipped to avoid a duplicate. Please retry the submission.",
                "skipped": True,
            }})
            continue
        if person_url and isinstance(person_url, str) and person_url.startswith("http"):
            author_ids.append(person_url)
            author_slots.append((author_idx, person_url))
            print(f"DEBUG custom author → {person_url}", file=sys.stderr)

# ── resolve custodian ─────────────────────────────────────────────────────────

custodian_data = data.get("custodian", {})
try:
    custodian_url = resolve_person(
        first_name=custodian_data.get("firstName",  ""),
        family_name=custodian_data.get("familyName", ""),
        orcid=normalize_orcid(custodian_data.get("orcid", "")),
        create_if_missing=True,
        kg_id=custodian_data.get("kgId"),
    )
except KGLookupError as e:
    print(
        f"DEBUG could not resolve custodian due to a KG connectivity issue — "
        f"skipped to avoid creating a duplicate Person: {e}", file=sys.stderr)
    results.append({"custodian": {
        "error": "Could not verify the custodian due to a KG connectivity issue — "
                 "skipped to avoid a duplicate. Please retry the submission.",
        "skipped": True,
    }})
    custodian_url = None

if custodian_url:
    print(f"DEBUG custodian → {custodian_url}", file=sys.stderr)
else:
    print(f"DEBUG custodian NOT resolved", file=sys.stderr)

# ── accessibility ─────────────────────────────────────────────────────────────

EMBARGO_ACCESS_ID = KG_PREFIX + "897dc2af-405d-4df3-9152-6d9e5cae55d8"

# ── build DatasetVersion attributes ──────────────────────────────────────────

dsv_attributes = {"@type": [f"{T}DatasetVersion"]}

if dsv_title:
    dsv_attributes["fullName"] = dsv_title
if dsv_short_title:
    dsv_attributes["shortName"] = dsv_short_title
# description, authors and custodian are NOT set on the DatasetVersion: they live on the Dataset only (see below)
if homepage:
    dsv_attributes["homepage"] = homepage
if support_channels:
    dsv_attributes["supportChannel"] = support_channels
if license_id:
    dsv_attributes["license"] = {"@id": license_id}

if embargo is True or embargo == "true":
    dsv_attributes["accessibility"] = {"@id": EMBARGO_ACCESS_ID}
    if embargo_date:
        dsv_attributes["releaseDate"] = embargo_date

if data_type_list:
    dsv_attributes["dataType"] = [{"@id": u} for u in data_type_list]

valid_authors = [u for _, u in author_slots if isinstance(
    u, str) and u.startswith("http")]

# The data custodian is an author too. By default the first one; the form can move
# them (contribution.custodianPosition, counted from 1 over the whole author list).
valid_authors = order_authors(
    author_slots, custodian_url, data.get("contribution", {}).get("custodianPosition"))
if custodian_url:
    print(f"DEBUG authors in order: {valid_authors}", file=sys.stderr)

if experimental_approach:
    dsv_attributes["experimentalApproach"] = as_id_list(experimental_approach)
if techniques:
    dsv_attributes["technique"] = as_id_list(techniques)
if preparation_types:
    dsv_attributes["preparationDesign"] = as_id_list(preparation_types)
if study_targets:
    dsv_attributes["studyTarget"] = as_id_list(study_targets)

# ── copyright ──────────────────────────────────────────────────────────────
# Copyright is an EMBEDDED object (unlike author/custodian/license, which are
# links to separately-created instances) — it's inlined directly as the
# value of DatasetVersion.copyright. Its `holder` field is still a link,
# though, so we still need to resolve/create the actual Person or
# Organization first.
d1 = data.get("dataset1", {})
if d1.get("copyright") in ("Yes", "yes", True, "true"):
    copyright_holder_type = d1.get("copyrightHolder", "Person")
    holder_url = None
    try:
        if copyright_holder_type == "Organization":
            holder_url = find_or_create_organization(
                d1.get("copyrightOrganization", ""))
        else:  # "Person" (default)
            holder_url = resolve_person(
                d1.get("copyrightFirstName", ""),
                d1.get("copyrightLastName", ""),
                create_if_missing=True,
            )
    except KGLookupError as e:
        print(f"DEBUG could not resolve copyright holder due to a KG connectivity issue — "
              f"skipping copyright info: {e}", file=sys.stderr)
        results.append({"copyright": {
            "error": "Could not verify the copyright holder due to a KG connectivity issue — "
                     "copyright info skipped. Please retry the submission.",
            "skipped": True,
        }})

    if holder_url and isinstance(holder_url, str) and holder_url.startswith("http"):
        # copyrightYear arrives as an ISO datetime string (e.g. from a date
        # picker: "2020-08-12T22:00:00.000Z") — Copyright.year wants just
        # the year, as an array of strings.
        raw_year = safe_trim(d1.get("copyrightYear", ""))
        year_str = raw_year[:4] if raw_year and raw_year[:4].isdigit(
        ) else None

        copyright_node = {
            "@type": [f"{T}Copyright"],
            "holder": [{"@id": holder_url}],
        }
        if year_str:
            copyright_node["year"] = [year_str]
        dsv_attributes["copyright"] = copyright_node
        print(
            f"DEBUG copyright → holder={holder_url} year={year_str}", file=sys.stderr)
    elif copyright_holder_type == "Organization" and nonempty(d1.get("copyrightOrganization")):
        print("DEBUG copyright organization could not be resolved/created — skipping copyright info",
              file=sys.stderr)
    elif copyright_holder_type != "Organization" and (nonempty(d1.get("copyrightFirstName")) or nonempty(d1.get("copyrightLastName"))):
        print("DEBUG copyright person could not be resolved/created — skipping copyright info",
              file=sys.stderr)

# ── related publications ──────────────────────────────────────────────────────
# Collected from two places in the form: the single "already published in a
# journal?" DOI field, and the free-form list of related-publication DOIs.
# Each becomes (or reuses) a DOI instance, linked via relatedPublication.
d2 = data.get("dataset2", {})
raw_dois = []

journal_doi_field = safe_trim(d2.get("Data2DoiJournal", ""))
if journal_doi_field:
    # the field's own hint text allows more than one DOI; split on common separators
    raw_dois.extend([p.strip() for p in re.split(
        r"[,\s]+", journal_doi_field) if p.strip()])

for pub in d2.get("relatedPublications", []):
    raw = safe_trim(pub.get("newPublication", ""))
    if raw:
        raw_dois.append(raw)

related_publication_ids = []
seen_dois = set()
for raw_doi in raw_dois:
    normalized = normalize_doi(raw_doi)
    if not normalized or normalized.lower() in seen_dois:
        continue
    seen_dois.add(normalized.lower())
    doi_url = find_or_create_doi(raw_doi)
    if doi_url and isinstance(doi_url, str) and doi_url.startswith("http"):
        related_publication_ids.append({"@id": doi_url})
    else:
        print(f"DEBUG related publication DOI '{raw_doi}' could not be resolved/created — skipping",
              file=sys.stderr)
        results.append({"relatedPublication": {
            "error": f"Could not verify or create DOI '{normalized}' — skipped. Please retry the submission.",
            "skipped": True,
        }})

if related_publication_ids:
    dsv_attributes["relatedPublication"] = related_publication_ids
    print(
        f"DEBUG relatedPublication → {len(related_publication_ids)} DOI(s)", file=sys.stderr)

print(
    f"DEBUG dsv_attributes:\n{json.dumps(dsv_attributes, indent=2)}", file=sys.stderr)

# ── 1. contributions ──────────────────────────────────────────────────────────


def build_contribution_nodes(data):
    """
    Build EMBEDDED Contribution objects for DatasetVersion.otherContribution.

    IMPORTANT: Contribution is an embedded object type in openMINDS (per the
    schema docs: "otherContribution — value type: embedded object array (1-N)
    of type Contribution"), NOT a linked type. It must NOT be created as a
    separate KG instance and referenced via {"@id": ...} — the KG schema
    doesn't accept that shape for an embedded property, which is why this
    previously silently failed to end up on the DatasetVersion at all.
    Confirmed against real KG data: the type-classification field on
    Contribution is named "type", not "contributionType".
    """
    contributions = []
    for entry in data.get("contribution", {}).get("contributor", {}).get("othercontr", []):
        person_url = nonempty(entry.get("selectedOtherContr", ""))
        if not person_url and entry.get("isCustom"):
            try:
                person_url = resolve_person(
                    entry.get("firstName", ""),
                    entry.get("lastName",  ""),
                    normalize_orcid(entry.get("orcid", "")),
                    create_if_missing=True,
                    kg_id=entry.get("kgId"),
                )
            except KGLookupError as e:
                contributor_name = f"{entry.get('firstName', '')} {entry.get('lastName', '')}".strip(
                )
                print(
                    f"DEBUG could not resolve contributor '{contributor_name}' due to a KG "
                    f"connectivity issue — skipped to avoid creating a duplicate Person: {e}", file=sys.stderr)
                results.append({"contribution": {
                    "error": f"Could not verify contributor '{contributor_name}' due to a KG "
                             f"connectivity issue — skipped to avoid a duplicate. Please retry.",
                    "skipped": True,
                }})
                continue
        if not person_url or not isinstance(person_url, str) or not person_url.startswith("http"):
            print(f"DEBUG skipping contribution — no valid person URL",
                  file=sys.stderr)
            continue
        # the frontend writes this under different keys depending on whether
        # the contributor is custom vs selected from the KG — check both
        contribution_types = entry.get(
            "selectedTypeContr") or entry.get("contributionTypes") or []
        contrib_node = {
            "@type":       [f"{T}Contribution"],
            "contributor": {"@id": person_url},
            "type":        [{"@id": ct} for ct in contribution_types if ct],
        }
        contributions.append(contrib_node)
    return contributions


contribution_nodes = build_contribution_nodes(data)
if contribution_nodes:
    dsv_attributes["otherContribution"] = contribution_nodes
    print(
        f"DEBUG otherContribution → {len(contribution_nodes)} embedded contribution(s)", file=sys.stderr)

# ── 2. patch DatasetVersion ───────────────────────────────────────────────────

# Copyright removed in the form (answer "No"): the embedded copyright of the DatasetVersion is removed too (PATCH null).
_copyright_cleared = False
if "copyright" not in dsv_attributes and "copyright" in d1 and d1.get("copyright") not in ("Yes", "yes", True, "true"):
    try:
        _had_copyright = bool((get_instance(dsv_id) or {}).get(V + "copyright"))
    except KGLookupError as e:
        _had_copyright = False
        print(f"DEBUG could not read the DatasetVersion's copyright: {e}", file=sys.stderr)
    if _had_copyright:
        dsv_attributes["copyright"] = None
        _copyright_cleared = True
        print("DEBUG copyright removed in the form → removing it from the DatasetVersion", file=sys.stderr)

# Emptied fields are removed in the KG only when the form was prefilled from the KG without a problem (kgLoadedOk)
CLEAR_EMPTIED = data.get("kgLoadedOk") is True
if CLEAR_EMPTIED:
    try:
        _dsv_now = get_instance(dsv_id) or {}
    except KGLookupError as e:
        _dsv_now = {}
        print(f"DEBUG could not read the DatasetVersion to find emptied fields: {e}", file=sys.stderr)
    _emptied = [k for k in ("homepage", "supportChannel", "relatedPublication", "otherContribution")
                if k not in dsv_attributes and _dsv_now.get(V + k) not in (None, [], {}, "")]
    if "accessibility" not in dsv_attributes and EMBARGO_ACCESS_ID in json.dumps(_dsv_now.get(V + "accessibility")):
        _emptied += ["accessibility", "releaseDate"]
    for k in _emptied:
        dsv_attributes[k] = None
        print(f"DEBUG DatasetVersion: {k} emptied in the form → removed in the KG", file=sys.stderr)

dsv_result = KG_patch(dsv_id, dsv_attributes, space=dsv_space)
if _copyright_cleared:
    try:
        if (get_instance(dsv_id) or {}).get(V + "copyright"):
            results.append({"copyright": {"error": "The copyright was removed in the form, but the Knowledge Graph still has it. Please remove it in the KG editor."}})
    except KGLookupError:
        pass
results.append({"datasetVersion": dsv_result})

# ── 2b. find or create parent Dataset and update it ──────────────────────────


def find_dataset_via_neighbors(dsv_uuid):
    """
    Fetch neighbors of the DatasetVersion and find the parent Dataset
    in the inbound list (Dataset points to DSV via hasVersion).
    Returns the Dataset UUID string, or None if genuinely not found. Raises
    KGLookupError if the lookup could not be completed — the caller must
    not treat that as "not found", since creating a new Dataset in that
    case risks a duplicate parent record for this DatasetVersion.
    """
    headers = {"accept": "*/*", "Authorization": "Bearer " + personal_token}
    url = f"https://core.kg.ebrains.eu/v3/instances/{dsv_uuid}/neighbors?stage=IN_PROGRESS"
    resp = kg_get_with_retry(url, headers)  # raises KGLookupError on failure
    print(f"DEBUG neighbors {url} → {resp.status_code}", file=sys.stderr)

    neighbors = resp.json().get("data", {})
    inbound = neighbors.get("inbound", []) or []

    dataset_type = "https://openminds.om-i.org/types/Dataset"
    for item in inbound:
        if dataset_type in (item.get("types") or []):
            dataset_uuid = item["id"]
            print(
                f"DEBUG found parent Dataset via neighbors: {dataset_uuid}", file=sys.stderr)
            return dataset_uuid

    print(f"DEBUG no parent Dataset found in neighbors inbound", file=sys.stderr)
    return None


def create_dataset(dsv_uuid, dataset_attributes):
    """
    Create a new Dataset instance in the collab space and link it to the DSV.
    """
    dataset_uuid = str(uuid4())
    dataset_node = {
        "@type":      [f"{T}Dataset"],
        "hasVersion": [{"@id": KG_PREFIX + dsv_uuid}],
        **dataset_attributes,
    }
    print(f"DEBUG creating new Dataset {dataset_uuid}", file=sys.stderr)
    result = KG_post(dataset_uuid, dataset_node)
    if isinstance(result, dict) and "error" in result:
        print(f"DEBUG FAILED to create Dataset: {result}", file=sys.stderr)
        return None
    print(f"DEBUG new Dataset → {KG_PREFIX + dataset_uuid}", file=sys.stderr)
    return dataset_uuid


def patch_dataset(dataset_uuid, dataset_attributes):
    """
    Patch an existing Dataset with updated metadata.
    Always ensures hasVersion references the current DSV.
    """
    dataset_node = {
        "@type":      [f"{T}Dataset"],
        "hasVersion": [{"@id": KG_PREFIX + dsv_id}],
        **dataset_attributes,
    }
    # the Dataset is changed where it lives (the same space as the DatasetVersion unless the KG says otherwise)
    ds_space = (instance_space(dataset_uuid) if dsv_space != EXPECTED_SPACE else None) or dsv_space
    result = KG_patch(dataset_uuid, dataset_node, space=ds_space)
    print(f"DEBUG patched Dataset {dataset_uuid} → {result}", file=sys.stderr)
    return result


# ── build Dataset attributes from form data ───────────────────────────────────
# The Dataset (not the DatasetVersion) carries the description, the authors and the data custodian.
# Title and short title are on both; license, embargo etc. live on the DatasetVersion only.

dataset_attributes = {}

if dsv_title:
    dataset_attributes["fullName"] = dsv_title
if dsv_short_title:
    dataset_attributes["shortName"] = dsv_short_title
if brief_summary:
    dataset_attributes["description"] = brief_summary
# authors
if valid_authors:
    dataset_attributes["author"] = [{"@id": a} for a in valid_authors]

# custodian
if custodian_url and isinstance(custodian_url, str) and custodian_url.startswith("http"):
    dataset_attributes["custodian"] = {"@id": custodian_url}

# ── find existing Dataset or create new one ───────────────────────────────────

try:
    dataset_uuid = find_dataset_via_neighbors(dsv_id)
except KGLookupError as e:
    print(
        f"DEBUG could not confirm whether a parent Dataset already exists for this "
        f"DatasetVersion — NOT creating one, to avoid a duplicate: {e}", file=sys.stderr)
    results.append({"dataset": {
        "error": "Could not verify whether a parent Dataset already exists, due to a KG "
                 "connectivity issue — skipped to avoid creating a duplicate. Please retry.",
        "skipped": True,
    }})
    dataset_uuid = None
else:
    if dataset_uuid:
        print(
            f"DEBUG updating existing Dataset {dataset_uuid}", file=sys.stderr)
        dataset_result = patch_dataset(dataset_uuid, dataset_attributes)
        results.append({"dataset": dataset_result})
    else:
        print(f"DEBUG no existing Dataset found — creating new one", file=sys.stderr)
        dataset_uuid = create_dataset(dsv_id, dataset_attributes)
        if dataset_uuid:
            results.append({"dataset": {"created": dataset_uuid}})
        else:
            results.append({"dataset": {"error": "failed to create Dataset"}})

# ── 3. subject helpers ────────────────────────────────────────────────────────


def find_instance_by_label(lookup_label, type_name):
    """
    Page through instances of `type_name` in this collab space looking for
    one whose lookupLabel matches. Returns the @id if found, None if the
    search completed and genuinely found nothing. Raises KGLookupError if the
    search could not be completed (network failure, KG error) — this is a
    DIFFERENT outcome from "not found" and callers must not conflate them.
    """
    headers = {"accept": "*/*", "Authorization": "Bearer " + personal_token}
    from_offset = 0
    page_size = 100
    vocab_label = "https://openminds.om-i.org/props/lookupLabel"
    while True:
        url = (
            f"https://core.kg.ebrains.eu/v3/instances"
            f"?stage=IN_PROGRESS&space=collab-d-{dsv_id}"
            f"&type=https://openminds.om-i.org/types/{type_name}"
            f"&size={page_size}&from={from_offset}"
        )
        # raises KGLookupError on failure
        resp = kg_get_with_retry(url, headers)
        items = resp.json().get("data", [])
        for item in items:
            if item.get(vocab_label) == lookup_label:
                print(
                    f"DEBUG found existing {type_name} '{lookup_label}' → {item['@id']}", file=sys.stderr)
                return item["@id"]
        if len(items) < page_size:
            return None  # genuinely confirmed: paged through everything, not found
        from_offset += page_size


def uuid_of(kg_id):
    """The uuid at the end of a KG @id (https://kg.ebrains.eu/api/instances/<uuid>), or of a bare uuid."""
    return str(kg_id).rstrip("/").split("/")[-1]


def as_list(value):
    if value is None:
        return []
    return value if isinstance(value, list) else [value]


def linked_state_uuids(payload):
    """The uuids of the states an instance's studiedState links to, in the KG's order."""
    return [uuid_of(link["@id"]) for link in as_list((payload or {}).get(V + "studiedState"))
            if isinstance(link, dict) and link.get("@id")]


class RefusedEntryError(Exception):
    """A form entry that is not written because of the instance it names; the message says why and what to do."""


# The KG instances this run has chosen to write for a form entry. Two form
# entries written to one instance would write over each other.
_claimed_kg_ids = set()
# The uuids of every kgId in the form (filled once the form is read, see
# form_kg_ids). An entry without kgId is never written to one of these by its
# lookup label: that instance belongs to the entry that was loaded from it.
_reserved_kg_ids = set()


def instance_for_entry(kg_id, lookup_label, type_name, linked_from=()):
    """
    The existing instance a form entry is written to, as (uuid, payload), or
    (None, None) when the entry is new.

    An entry with a kg_id (the @id it was loaded with from the KG) is that
    instance. It must still exist and be of `type_name`. A subject, group,
    sample or collection must be in this dataset's collab space, the only
    space the form loads them from. A state may live in another space when
    the instance in `linked_from` (the uuids of the states its subject,
    group, sample or collection links to now) already links to it.
    Otherwise RefusedEntryError.

    An entry without kg_id is the instance of `type_name` in the collab
    space with the same lookupLabel, if there is one, unless that instance
    is another entry's (its kgId, or found by label for an earlier entry):
    then RefusedEntryError.

    Raises KGLookupError when the KG could not be asked.
    """
    if kg_id:
        instance_uuid = uuid_of(kg_id)
        what = f"{type_name} '{lookup_label}' ({KG_PREFIX + instance_uuid})"
        ask = "It was not written. Please ask your curator."
        if instance_uuid in _claimed_kg_ids:
            raise RefusedEntryError(f"{what} is written by another entry of the form already. It was not written.")
        payload = get_instance(instance_uuid)
        if payload is None:
            raise RefusedEntryError(f"{what} is no longer in the Knowledge Graph. {ask}")
        if T + type_name not in as_list(payload.get("@type")):
            raise RefusedEntryError(f"{what} is not a {type_name} in the Knowledge Graph. {ask}")
        space = payload.get(_META_SPACE)
        if space != EXPECTED_SPACE and instance_uuid not in linked_from:
            raise RefusedEntryError(
                f"{what} is in the space {space}, not in the space {EXPECTED_SPACE} of this dataset. {ask}")
        _claimed_kg_ids.add(instance_uuid)
        return instance_uuid, payload
    existing_id = find_instance_by_label(lookup_label, type_name)
    if not existing_id:
        return None, None
    instance_uuid = uuid_of(existing_id)
    if instance_uuid in _claimed_kg_ids or instance_uuid in _reserved_kg_ids:
        raise RefusedEntryError(
            f"{type_name} '{lookup_label}' has the same label as {KG_PREFIX + instance_uuid}, which another entry "
            f"of the form is written to. It was not written. Please give it another name.")
    _claimed_kg_ids.add(instance_uuid)
    return instance_uuid, (get_instance(instance_uuid) or {})


def lookup_failed(type_name, lookup_label, error):
    """The result entry for a form entry that was not written because the KG could not be asked or refused it."""
    if isinstance(error, RefusedEntryError):
        print(f"DEBUG not writing {type_name} '{lookup_label}': {error}", file=sys.stderr)
        return {"error": str(error), "skipped": True}
    print(
        f"DEBUG could not confirm whether {type_name} '{lookup_label}' already exists — "
        f"NOT creating, to avoid a duplicate: {error}", file=sys.stderr)
    return {
        "error": f"Could not verify {type_name} '{lookup_label}' due to a KG connectivity "
                 f"issue — skipped to avoid creating a duplicate. Please retry the submission.",
        "skipped": True,
    }


def node_for_patch(node):
    """
    The node to PATCH onto an instance that already exists: `node` without
    internalIdentifier. A PATCH replaces every property it is sent, and the
    internalIdentifier of an existing instance may have been set by a curator
    or another tool to something other than the lookup label the wizard
    builds. A new instance still gets internalIdentifier from the wizard,
    also when the PATCH finds the instance gone and creates it (pass the
    full node to KG_patch as create_attr).
    """
    return {k: v for k, v in node.items() if k != "internalIdentifier"}


# Optional properties of the form's specimens that are removed in the KG when the person emptied them in the form.
CLEARABLE = {
    "Subject": ("biologicalSex",),
    "SubjectState": ("age", "weight", "additionalRemarks", "handedness", "relativeTimeIndication"),
    "SubjectGroup": ("biologicalSex", "additionalRemarks"),
    "SubjectGroupState": ("ageCategory", "attribute", "pathology", "handedness", "age"),
    "TissueSample": ("biologicalSex", "laterality"),
    "TissueSampleState": ("age", "weight", "additionalRemarks", "relativeTimeIndication"),
    "TissueSampleCollection": ("biologicalSex", "type", "laterality", "origin", "additionalRemarks"),
    "TissueSampleCollectionState": ("attribute", "age"),
}


def write_entry(target, local_uuid, node, identified_by_kg_id):
    """
    Writes `node` to the instance `target` = (uuid, payload) from
    instance_for_entry: a PATCH in the space the instance is in (keeping its
    internalIdentifier, see node_for_patch), or, when target names no
    instance, a POST that creates it as `local_uuid`. An instance identified
    by the @id of the form entry is never created again by the PATCH (a 404
    is reported). Returns (final_uuid, result).
    """
    instance_uuid, payload = target
    if instance_uuid:
        space = (payload or {}).get(_META_SPACE) or EXPECTED_SPACE
        patch_node = dict(node_for_patch(node))
        # what the person emptied in the form, and the KG still has, is removed there (PATCH null) — only for an
        # instance the form was loaded from, and only when the form was prefilled from the KG without a problem
        if identified_by_kg_id and CLEAR_EMPTIED:
            kind = node["@type"][0].split("/")[-1]
            for prop in CLEARABLE.get(kind, ()):
                if prop not in patch_node and (payload or {}).get(V + prop) not in (None, [], {}, ""):
                    patch_node[prop] = None
                    print(f"DEBUG {kind} {instance_uuid}: {prop} emptied in the form → removed in the KG", file=sys.stderr)
        result = KG_patch(instance_uuid, patch_node, space=space, create_attr=node,
                          create_if_missing=not identified_by_kg_id)
        print(f"DEBUG updated existing {node['@type'][0].split('/')[-1]} {instance_uuid}", file=sys.stderr)
        return instance_uuid, result
    return local_uuid, KG_post(local_uuid, node)


def post_or_patch(kg_id, local_uuid, node, lookup_label, type_name, linked_from=()):
    """
    Writes one form entry to the instance instance_for_entry finds for it,
    or creates it (with `local_uuid`) when there is none.

    Returns (final_uuid, result_dict). final_uuid is None if the entry was
    not written: the existence check could not be confirmed (KGLookupError)
    or the instance it names cannot be written by it (RefusedEntryError). The caller MUST treat that as
    "skip this item", never fall back to creating one anyway, since that's
    exactly how duplicates happened during the DNS outage.
    """
    try:
        target = instance_for_entry(kg_id, lookup_label, type_name, linked_from)
    except (KGLookupError, RefusedEntryError) as e:
        return None, lookup_failed(type_name, lookup_label, e)
    return write_entry(target, local_uuid, node, bool(kg_id))


def state_labels(owner_label, state_entries, loaded_states):
    """
    The lookupLabel of each state of a subject or tissue sample, in form
    order. A state loaded from the KG keeps the label it was loaded with, so
    reordering or removing time points never moves a label to another
    instance. A new state gets "<owner>_state<n>": n is its position counted
    from 1, raised until no state of the same owner has that label, the
    states loaded with the owner and since removed from the form included.
    """
    taken = {safe_trim(s.get("lookupLabel")) for s in (loaded_states or []) if nonempty(s.get("lookupLabel"))}
    taken |= {safe_trim(st.get("lookupLabel")) for st in state_entries
              if st.get("kgId") and nonempty(st.get("lookupLabel"))}
    labels = []
    for idx, st in enumerate(state_entries):
        if st.get("kgId") and nonempty(st.get("lookupLabel")):
            labels.append(safe_trim(st["lookupLabel"]))
            continue
        n = idx + 1
        while f"{owner_label}_state{n}" in taken:
            n += 1
        label = f"{owner_label}_state{n}"
        taken.add(label)
        labels.append(label)
    return labels


def studied_state_links(payload, written_uuids, loaded_states, form_state_kg_ids):
    """
    The studiedState of a subject, group, sample or collection, and the
    states this submission unlinks from it.

    payload: what the KG holds for the instance now (None for a new one).
    written_uuids: the states the form wrote, in form order.
    loaded_states: the states loaded with the entry ([{kgId, lookupLabel}]).
    form_state_kg_ids: the @ids of the loaded states the form still has.

    The states the form wrote come first. A state the instance links to now
    stays linked unless it was loaded and the form no longer has it (the
    person removed that time point): that one is unlinked, not deleted. A
    state the form did not load stays linked.
    """
    removed = {uuid_of(s["kgId"]) for s in (loaded_states or []) if s.get("kgId")}
    removed -= {uuid_of(k) for k in form_state_kg_ids if k}
    links = list(dict.fromkeys(written_uuids))
    unlinked = []
    for u in linked_state_uuids(payload):
        if u in links:
            continue
        if u in removed:
            unlinked.append(u)
        else:
            links.append(u)
    return [{"@id": KG_PREFIX + u} for u in links], unlinked


# What this submission unlinked, for the person: states removed from a subject,
# group, sample or collection, and specimens no longer studied by the dataset
# version. Nothing is deleted from the KG.
unlinked_report = []


def report_unlinked(state_uuids, loaded_states, state_type, owner_type, owner_label):
    label_of = {uuid_of(s["kgId"]): s.get("lookupLabel") for s in (loaded_states or []) if s.get("kgId")}
    for u in state_uuids:
        unlinked_report.append({"type": state_type, "id": KG_PREFIX + u, "label": label_of.get(u) or "",
                                "unlinkedFrom": f"{owner_type} '{owner_label}'"})
        print(f"DEBUG unlinked {state_type} {u} from {owner_type} '{owner_label}'", file=sys.stderr)


def build_subject_instance(subject, group_uuid=None):
    subject_uuid = str(uuid4())
    subject_id_str = safe_trim(subject.get("subjectID", subject_uuid))

    subject_node = {
        "@type":              [f"{T}Subject"],
        "lookupLabel":        subject_id_str,
        "internalIdentifier": subject_id_str,
        # studiedState is filled in by the caller once every state below has
        # been resolved — a subject can now have several states (time
        # points), so this ends up a list rather than a single link.
    }

    if subject.get("bioSex"):
        subject_node["biologicalSex"] = {"@id": subject["bioSex"]}

    apply_strain_species(subject_node, subject.get(
        "strain", ""), subject.get("species", ""))

    if group_uuid:
        subject_node["isPartOf"] = {"@id": KG_PREFIX + group_uuid}

    # ── states (time points) ────────────────────────────────────────────────
    # Every subject has at least one state. Additional states (added via
    # "+ add new time point" in the UI) represent later time points for the
    # SAME subject and get chained via descendedFrom -> the previous state.
    # That link can only be set once the previous state's REAL confirmed
    # uuid is known (new vs. already-existing) — so building it here would
    # be premature; the caller wires descendedFrom in while resolving each
    # state in order, same reasoning as the group/collection uuid-before-
    # children fix from earlier.
    state_entries = subject.get("states") or [{}]
    labels = state_labels(subject_id_str, state_entries, subject.get("loadedStates"))
    built_states = []
    for idx, st in enumerate(state_entries):
        state_uuid = str(uuid4())
        label = labels[idx]
        state_node = {
            "@type":              [f"{T}SubjectState"],
            "lookupLabel":        label,
            "internalIdentifier": label,
        }
        if st.get("ageCategory"):
            state_node["ageCategory"] = {"@id": st["ageCategory"]}
        # handedness is now a subject-level field in the wizard (shown once,
        # not per time point — it doesn't vary between them) — but the
        # schema still wants it on every SubjectState, so the same
        # subject-level value gets applied to each one here.
        if subject.get("handedness"):
            state_node["handedness"] = {"@id": subject["handedness"]}

        pathology_ids = []
        for d in (st.get("disease") or []):
            if d:
                pathology_ids.append({"@id": d})
        for d in (st.get("diseaseModel") or []):
            if d:
                pathology_ids.append({"@id": d})
        state_node["pathology"] = pathology_ids
        state_node["attribute"] = as_id_list(st.get("subjectAttribute") or [])

        st_remarks = nonempty(st.get("additionalRemarks", ""))
        if st_remarks:
            state_node["additionalRemarks"] = st_remarks

        if nonempty(st.get("age", "")) and nonempty(st.get("ageUnit", "")):   # no unit: not uploaded (no invented default)
            state_node["age"] = {
                "@type": f"{T}QuantitativeValue",
                "unit":  {"@id": st["ageUnit"]},
                "value": normalize_numeric_value(st["age"])
            }
        if nonempty(st.get("weight", "")) and nonempty(st.get("weightUnit", "")):   # no unit: not uploaded (no invented default)
            state_node["weight"] = {
                "@type": f"{T}QuantitativeValue",
                "unit":  {"@id": st["weightUnit"]},
                "value": normalize_numeric_value(st["weight"])
            }

        # relativeTimeIndication ("N days/weeks/etc since the previous
        # state") only applies from the 2nd state onward, and only when
        # BOTH a value and a unit are actually given — deliberately no
        # invented default unit here (unlike age/weight above, which reuse
        # established fallback units already used elsewhere in this file).
        rel_time = None
        if idx > 0 and nonempty(st.get("relativeTimeValue", "")) and nonempty(st.get("relativeTimeUnit", "")):
            rel_time = {
                "@type": f"{T}QuantitativeValue",
                "unit":  {"@id": st["relativeTimeUnit"]},
                "value": normalize_numeric_value(st["relativeTimeValue"])
            }

        built_states.append((state_uuid, state_node, label, rel_time, nonempty(st.get("kgId"))))

    return (subject_uuid, subject_node), built_states


def resolve_subject_states(built_states, results, linked_from=()):
    """
    Sequentially resolve (create-or-reuse) each of a subject's states in
    order, chaining descendedFrom from state N to state N-1's REAL final
    uuid — only known once state N-1 has actually been resolved, which is
    why this can't happen inside build_subject_instance itself. Returns the
    ordered list of final state uuids, or None if any state in the chain
    couldn't be confirmed (stopping there rather than resolving further
    states on top of a broken/skipped link).
    """
    final_state_uuids = []
    prev_state_uuid = None
    for state_uuid, state_node, label, rel_time, kg_id in built_states:
        if prev_state_uuid is not None:
            state_node["descendedFrom"] = {"@id": KG_PREFIX + prev_state_uuid}
            if rel_time:
                state_node["relativeTimeIndication"] = rel_time
        final_st_uuid, state_result = post_or_patch(
            kg_id, state_uuid, state_node, label, "SubjectState", linked_from)
        results.append({"subjectState": state_result})
        if final_st_uuid is None:
            return None
        final_state_uuids.append(final_st_uuid)
        prev_state_uuid = final_st_uuid
    return final_state_uuids


def resolve_tissue_states(built_states, results, state_type, result_key, first_state_descended_from=None,
                          linked_from=()):
    """
    Same sequential resolve-and-chain pattern as resolve_subject_states, but
    for TissueSampleState/TissueSampleCollectionState, with one difference:
    state[0] can optionally carry an EXTERNAL descendedFrom — the linked
    subject's state — while state[1+] always chain to the sample/
    collection's OWN previous state (its own processing timeline: fresh ->
    fixed -> sectioned -> stained, etc., independent of subject linkage).

    first_state_descended_from should be None for samples that belong to a
    collection — those connect to the subject ONLY via isPartOf -> the
    collection (see build_tissue_sample_instance), never a direct link on
    the sample's own state, to avoid the "same sample shows up twice in the
    KG browse tree" duplicate-path bug from earlier.
    """
    final_state_uuids = []
    prev_state_uuid = None
    for idx, (state_uuid, state_node, label, rel_time, kg_id) in enumerate(built_states):
        if idx == 0:
            if first_state_descended_from:
                state_node["descendedFrom"] = {
                    "@id": first_state_descended_from}
        elif prev_state_uuid is not None:
            state_node["descendedFrom"] = {"@id": KG_PREFIX + prev_state_uuid}
            if rel_time:
                state_node["relativeTimeIndication"] = rel_time
        final_st_uuid, state_result = post_or_patch(
            kg_id, state_uuid, state_node, label, state_type, linked_from)
        results.append({result_key: state_result})
        if final_st_uuid is None:
            return None
        final_state_uuids.append(final_st_uuid)
        prev_state_uuid = final_st_uuid
    return final_state_uuids

# ── 4. process subjects ───────────────────────────────────────────────────────


subject_metadata = data.get("subjectMetadata", {})
specimen_list = []
sample_id_to_kg_uuid = {}
# Maps the wizard's local subject id -> ALL of that subject's SubjectState
# KG URLs, in order, each tagged with its wizard-local state id. Used to
# link TissueSampleState/TissueSampleCollectionState.descendedFrom back to
# a SPECIFIC time point of the correct subject, per openMINDS' provenance
# pattern — not just always the first/baseline state, since a tissue sample
# can now be extracted at any of a subject's recorded time points.
subject_id_to_states = {}


def form_kg_ids(metadata):
    """The uuids of every kgId in the form's subjectMetadata: entries, their states and members."""
    found = set()

    def walk(node):
        if isinstance(node, list):
            for item in node:
                walk(item)
        elif isinstance(node, dict):
            if nonempty(node.get("kgId")):
                found.add(uuid_of(node["kgId"]))
            for key in ("states", "subjects", "samples", "groupState", "collectionState"):
                walk(node.get(key))
    for key in ("subjects", "subjectGroups", "tissueSamples", "tissueCollections"):
        walk(metadata.get(key))
    return found


_reserved_kg_ids |= form_kg_ids(subject_metadata)

# Specimens of the form that were not written although the KG instance they
# stand for is known (their kgId, or the instance found by their label). The
# dataset version keeps its link to them (see section 6).
refused_specimens = []
# True when a specimen was not written and its instance is not known: then
# section 6 unlinks nothing from the dataset version.
specimen_unknown_failure = False


def refuse_specimen(instance_uuid):
    global specimen_unknown_failure
    if instance_uuid:
        refused_specimens.append(instance_uuid)
    else:
        specimen_unknown_failure = True


def refuse_members(entries):
    """A group or collection that is not written: its members are not written either."""
    for entry in entries or []:
        refuse_specimen(uuid_of(entry["kgId"]) if nonempty(entry.get("kgId")) else None)


# The KG instance of each entry written, so the form can take it over as the
# entry's kgId (see applyWrittenIdentities in src/components/kgIdentity.js):
# {"entry": local id, "kind", "kgId", "states": [{"entry": local state id or
# None, "kgId", "lookupLabel"}]}
written_entries = []


def record_written(kind, entry, instance_uuid, states):
    written_entries.append({
        "entry": entry.get("id"), "kind": kind, "kgId": KG_PREFIX + instance_uuid,
        "states": [{"entry": local_id, "kgId": KG_PREFIX + su, "lookupLabel": label}
                   for local_id, su, label in states],
    })


def resolve_descended_state_uuid(subject_id, requested_state_id=None):
    """
    Given a wizard-local subject id and (optionally) a specific wizard-local
    state id, return the matching SubjectState's KG uuid. Falls back to the
    subject's first/baseline state if no specific state was requested, or
    if the requested one can't be found (e.g. stale reference).
    """
    entries = subject_id_to_states.get(subject_id)
    if not entries:
        return None
    if requested_state_id:
        for local_state_id, kg_uuid in entries:
            if str(local_state_id) == str(requested_state_id):
                return kg_uuid
    return entries[0][1]


def find_raw_subject_by_id(subject_id):
    """
    Looks up a subject's RAW wizard-submitted data (species/strain/bioSex,
    and its states with age/disease/diseaseModel) by wizard-local id — used
    by collections to inherit and display Species/Strain/Sex/Pathology/Age
    from their linked subject, since that data no longer lives on the
    collection's individual samples (moved to the collection level).
    """
    if not subject_id:
        return None
    for s in subject_metadata.get("subjects", []):
        if s.get("id") == subject_id:
            return s
    for g in subject_metadata.get("subjectGroups", []):
        for s in g.get("subjects", []):
            if s.get("id") == subject_id:
                return s
    return None


def resolve_raw_subject_state(subject, state_id=None):
    """Same fallback logic as resolve_descended_state_uuid, but returns the
    raw state dict (age/disease/diseaseModel/etc.) instead of a KG uuid."""
    if not subject:
        return None
    states = subject.get("states") or [{}]
    if state_id:
        for st in states:
            if st.get("id") == state_id:
                return st
    return states[0]


def write_subject(subject, group_uuid=None):
    """
    Writes one subject and its states (time points) and registers it for
    the dataset version and for the tissue samples that link to it. The
    subject's own instance is found first, so its current studiedState is
    known before the states are written. Returns the subject's final uuid,
    or None when it was skipped (the reason is in `results`).
    """
    (subj_uuid, subj_node), built_states = build_subject_instance(subject, group_uuid=group_uuid)
    subject_id_str = subj_node["lookupLabel"]
    kg_id = nonempty(subject.get("kgId"))
    try:
        target = instance_for_entry(kg_id, subject_id_str, "Subject")
    except (KGLookupError, RefusedEntryError) as e:
        results.append({"subject": lookup_failed("Subject", subject_id_str, e)})
        refuse_specimen(uuid_of(kg_id) if kg_id else None)
        return None
    payload = target[1]

    final_state_uuids = resolve_subject_states(built_states, results, linked_state_uuids(payload))
    if not final_state_uuids:
        # couldn't confirm one of the states in the chain — already
        # reported; skip this subject rather than risk creating it
        # with a missing/broken state link
        if target[0]:
            refuse_specimen(target[0])
        return None

    state_entries_raw = subject.get("states") or [{}]
    links, unlinked = studied_state_links(
        payload, final_state_uuids, subject.get("loadedStates"), [st.get("kgId") for st in state_entries_raw])
    subj_node["studiedState"] = links

    final_uuid, subj_result = write_entry(target, subj_uuid, subj_node, bool(kg_id))
    results.append({"subject": subj_result})
    if "error" not in subj_result:
        report_unlinked(unlinked, subject.get("loadedStates"), "SubjectState", "subject", subject_id_str)
        record_written("subject", subject, final_uuid, [
            (state_entries_raw[idx].get("id"), su, built_states[idx][2]) for idx, su in enumerate(final_state_uuids)])

    specimen_list.append({"@id": KG_PREFIX + final_uuid})
    sample_id_to_kg_uuid[subject.get("id")] = KG_PREFIX + final_uuid
    # register every state (time point) this subject has, so tissue
    # samples/collections can later pick a SPECIFIC one, not just
    # the baseline/first state
    subject_id_to_states[subject.get("id")] = [
        (state_entries_raw[idx].get("id"), KG_PREFIX + su)
        for idx, su in enumerate(final_state_uuids)
    ]
    return final_uuid


if subject_metadata.get("subjectGroups"):
    for group in subject_metadata["subjectGroups"]:
        subjects = group.get("subjects", [])
        group_label = safe_trim(group.get("name", str(uuid4())))
        group_kg_id = nonempty(group.get("kgId"))

        # ── determine the group's REAL final UUID first ────────────────────
        # This must happen BEFORE building any subjects below, because each
        # subject's isPartOf link needs to point at whatever UUID the group
        # will actually end up with. Building subjects first against a
        # freshly-generated placeholder UUID only worked when the group was
        # always newly created — once an existence check was added (to stop
        # duplicate SubjectGroups), a group that already existed would get
        # PATCHed using ITS OWN uuid, leaving every subject's isPartOf
        # pointing at a placeholder that was never actually written to the
        # KG (shows as "Not found" in the KG editor).
        try:
            group_target = instance_for_entry(group_kg_id, group_label, "SubjectGroup")
        except (KGLookupError, RefusedEntryError) as e:
            print(f"DEBUG skipping SubjectGroup '{group_label}' entirely to avoid a duplicate or a "
                  f"broken isPartOf link: {e}", file=sys.stderr)
            results.append({"subjectGroup": lookup_failed("SubjectGroup", group_label, e)})
            refuse_specimen(uuid_of(group_kg_id) if group_kg_id else None)
            refuse_members(subjects)
            continue

        group_uuid = group_target[0] or str(uuid4())
        group_payload = group_target[1]

        for subject in subjects:
            write_subject(subject, group_uuid=group_uuid)

        all_bio_sex = list({s["bioSex"] for s in subjects if s.get("bioSex")})

        # ── group-level state (SubjectGroupState) ───────────────────────────
        # A genuinely different type from the individual subjects' own
        # SubjectState (same property name on SubjectGroup.studiedState,
        # different type — see the earlier fix that stopped incorrectly
        # reusing member subjects' states here). Built from group.groupState
        # data collected in the wizard UI; only created when there's
        # actually something to put in it. A group state loaded from the KG
        # is always written back, with the label it was loaded with.
        group_state_data = group.get("groupState") or {}
        gs_kg_id = nonempty(group_state_data.get("kgId"))
        written_group_states = []
        has_group_state_data = bool(
            group_state_data.get("ageCategory") or
            group_state_data.get("attribute") or
            group_state_data.get("handedness") or
            group_state_data.get("pathology") or
            nonempty(group_state_data.get("ageMin", "")) or
            nonempty(group_state_data.get("ageMax", ""))
        )
        if has_group_state_data or gs_kg_id:
            gs_label = (gs_kg_id and nonempty(group_state_data.get("lookupLabel"))) or group_label + "_state"
            gs_node = {
                "@type":              [f"{T}SubjectGroupState"],
                "lookupLabel":        gs_label,
                "internalIdentifier": gs_label,
            }
            if group_state_data.get("ageCategory"):
                gs_node["ageCategory"] = as_id_list(
                    group_state_data["ageCategory"])
            if group_state_data.get("attribute"):
                gs_node["attribute"] = as_id_list(
                    group_state_data["attribute"])
            if group_state_data.get("pathology"):
                gs_node["pathology"] = as_id_list(
                    group_state_data["pathology"])
            # handedness is single-valued on SubjectGroupState (matching how
            # the wizard treats it per-subject, as a single-select, not a
            # multi-select like attribute/pathology) — the wizard's group-
            # level aggregate can legitimately show several distinct values
            # across a group's subjects, but there's no way to represent
            # "this group has both left- and right-handed subjects" in a
            # single-valued property. Only set it when the group
            # unambiguously agrees on exactly one value; skip otherwise
            # rather than send multiple values to a field that can't hold
            # them.
            handedness_values = group_state_data.get("handedness") or []
            if len(handedness_values) == 1:
                gs_node["handedness"] = {"@id": handedness_values[0]}

            age_min = nonempty(group_state_data.get("ageMin", ""))
            age_max = nonempty(group_state_data.get("ageMax", ""))
            if age_min or age_max:
                age_range = {"@type": f"{T}QuantitativeValueRange"}
                if age_min and nonempty(group_state_data.get("ageMinUnit", "")):
                    age_range["minValue"] = normalize_numeric_value(age_min)
                    age_range["minValueUnit"] = {
                        "@id": group_state_data["ageMinUnit"]}
                if age_max and nonempty(group_state_data.get("ageMaxUnit", "")):
                    age_range["maxValue"] = normalize_numeric_value(age_max)
                    age_range["maxValueUnit"] = {
                        "@id": group_state_data["ageMaxUnit"]}
                if len(age_range) > 1:   # a value without a unit is not uploaded
                    gs_node["age"] = age_range

            final_gs_uuid, gs_result = post_or_patch(
                gs_kg_id, str(uuid4()), gs_node, gs_label, "SubjectGroupState", linked_state_uuids(group_payload))
            results.append({"subjectGroupState": gs_result})
            if final_gs_uuid is not None:
                written_group_states.append(final_gs_uuid)
            # if final_gs_uuid is None, the failure is already reported in
            # gs_result — the group itself still gets created, just without
            # this link, rather than blocking the whole group

        group_node = {
            "@type":              [f"{T}SubjectGroup"],
            "lookupLabel":        group_label,
            "internalIdentifier": group_label,
            "quantity":           len(subjects),
            "numberOfSubjects":   len(subjects),
        }
        group_links, group_unlinked = studied_state_links(
            group_payload, written_group_states, group.get("loadedStates"), [gs_kg_id])
        if group_links:
            group_node["studiedState"] = group_links
        apply_strain_species_group(group_node, subjects)
        if all_bio_sex:
            group_node["biologicalSex"] = [{"@id": s} for s in all_bio_sex]
        remarks = nonempty(group.get("additionalRemarks", ""))
        if remarks:
            group_node["additionalRemarks"] = remarks

        # group_uuid was already confirmed above (new or existing) — post or
        # patch using that SAME uuid, so it matches what the subjects above
        # already linked to via isPartOf.
        _, group_result = write_entry(group_target, group_uuid, group_node, bool(group_kg_id))
        results.append({"subjectGroup": group_result})
        if "error" not in group_result:
            report_unlinked(group_unlinked, group.get("loadedStates"), "SubjectGroupState", "subject group", group_label)
            record_written("group", group, group_uuid,
                           [(None, written_group_states[0], gs_label)] if written_group_states else [])

        specimen_list.append({"@id": KG_PREFIX + group_uuid})
        print(
            f"DEBUG posted SubjectGroup '{group.get('name')}' with {len(subjects)} subjects", file=sys.stderr)

if subject_metadata.get("subjects"):
    for subject in subject_metadata["subjects"]:
        write_subject(subject)

# ── 5. tissue samples ─────────────────────────────────────────────────────────


def build_tissue_sample_instance(sample, collection_uuid=None):
    sample_uuid = str(uuid4())
    sample_id_str = safe_trim(sample.get("sampleID", sample_uuid))

    sample_node = {
        "@type":              [f"{T}TissueSample"],
        "lookupLabel":        sample_id_str,
        "internalIdentifier": sample_id_str,
        # studiedState filled in by the caller once every state below has
        # been resolved — a sample can have several states (time points),
        # so this ends up a list rather than a single link.
    }

    if sample.get("type"):
        sample_node["type"] = {"@id": sample["type"]}
    if sample.get("biologicalSex"):
        sample_node["biologicalSex"] = {"@id": sample["biologicalSex"]}
    if sample.get("laterality"):
        sample_node["laterality"] = {"@id": sample["laterality"]}
    if sample.get("origin"):
        sample_node["origin"] = {"@id": sample["origin"]}
    if collection_uuid:
        sample_node["isPartOf"] = {"@id": KG_PREFIX + collection_uuid}

    apply_strain_species(sample_node, sample.get(
        "strain", ""), sample.get("species", ""))

    # ── states (time points) ────────────────────────────────────────────────
    # A sample can have several states of its own now — e.g. fresh -> fixed
    # -> sectioned -> stained — independent of "which subject/time point it
    # was extracted from" (that provenance link is wired in by the caller
    # via resolve_tissue_states, on state[0] only, and only for samples NOT
    # in a collection — see the note there).
    state_entries = sample.get("states") or [{}]
    labels = state_labels(sample_id_str, state_entries, sample.get("loadedStates"))
    built_states = []
    for idx, st in enumerate(state_entries):
        state_uuid = str(uuid4())
        label = labels[idx]
        state_node = {
            "@type":              [f"{T}TissueSampleState"],
            "lookupLabel":        label,
            "internalIdentifier": label,
            # pathology is a sample-level field in the wizard (shown once,
            # not per time point — it's a fixed fact about the specimen,
            # not something that varies as it's processed) — but the
            # schema still wants it on every TissueSampleState, so the
            # same sample-level value gets applied to each one here.
            "pathology":          [{"@id": p} for p in (sample.get("pathology") or []) if p],
            "attribute":          as_id_list(st.get("tissueSampleAttribute") or []),
        }
        st_remarks = nonempty(st.get("additionalRemarks", ""))
        if st_remarks:
            state_node["additionalRemarks"] = st_remarks

        if nonempty(st.get("age", "")) and nonempty(st.get("ageUnit", "")):   # no unit: not uploaded (no invented default)
            state_node["age"] = {
                "@type": f"{T}QuantitativeValue",
                "unit":  {"@id": st["ageUnit"]},
                "value": normalize_numeric_value(st["age"])
            }
        if nonempty(st.get("weight", "")) and nonempty(st.get("weightUnit", "")):   # no unit: not uploaded (no invented default)
            state_node["weight"] = {
                "@type": f"{T}QuantitativeValue",
                "unit":  {"@id": st["weightUnit"]},
                "value": normalize_numeric_value(st["weight"])
            }

        rel_time = None
        if idx > 0 and nonempty(st.get("relativeTimeValue", "")) and nonempty(st.get("relativeTimeUnit", "")):
            rel_time = {
                "@type": f"{T}QuantitativeValue",
                "unit":  {"@id": st["relativeTimeUnit"]},
                "value": normalize_numeric_value(st["relativeTimeValue"])
            }

        built_states.append((state_uuid, state_node, label, rel_time, nonempty(st.get("kgId"))))

    return (sample_uuid, sample_node), built_states


def write_tissue_sample(sample, collection_uuid=None, first_descended_from=None):
    """
    Writes one tissue sample and its states, the same way write_subject
    writes a subject. Returns the sample's final uuid, or None when it was
    skipped (the reason is in `results`).
    """
    (s_uuid, s_node), built_states = build_tissue_sample_instance(sample, collection_uuid=collection_uuid)
    sample_id_str = s_node["lookupLabel"]
    kg_id = nonempty(sample.get("kgId"))
    try:
        target = instance_for_entry(kg_id, sample_id_str, "TissueSample")
    except (KGLookupError, RefusedEntryError) as e:
        results.append({"tissueSample": lookup_failed("TissueSample", sample_id_str, e)})
        refuse_specimen(uuid_of(kg_id) if kg_id else None)
        return None
    payload = target[1]

    final_state_uuids = resolve_tissue_states(
        built_states, results, "TissueSampleState", "tissueSampleState", first_descended_from,
        linked_state_uuids(payload))
    if not final_state_uuids:
        if target[0]:
            refuse_specimen(target[0])
        return None  # couldn't confirm one of the states in the chain — already reported

    state_entries_raw = sample.get("states") or [{}]
    links, unlinked = studied_state_links(
        payload, final_state_uuids, sample.get("loadedStates"), [st.get("kgId") for st in state_entries_raw])
    s_node["studiedState"] = links

    final_s_uuid, s_result = write_entry(target, s_uuid, s_node, bool(kg_id))
    results.append({"tissueSample": s_result})
    if "error" not in s_result:
        report_unlinked(unlinked, sample.get("loadedStates"), "TissueSampleState", "tissue sample", sample_id_str)
        record_written("tissueSample", sample, final_s_uuid, [
            (state_entries_raw[idx].get("id"), su, built_states[idx][2]) for idx, su in enumerate(final_state_uuids)])

    specimen_list.append({"@id": KG_PREFIX + final_s_uuid})
    return final_s_uuid

# ── flat tissue samples ───────────────────────────────────────────────────────


for sample in subject_metadata.get("tissueSamples", []):
    # flat (standalone) samples connect to their subject's state directly —
    # descendedFrom on state[0] only; state[1+] chain among themselves
    linked_subj_id = sample.get("linkedSubjectId")
    linked_state_id = sample.get("linkedSubjectStateId")
    first_descended_from = (
        resolve_descended_state_uuid(linked_subj_id, linked_state_id)
        if linked_subj_id else None
    )
    write_tissue_sample(sample, first_descended_from=first_descended_from)

# ── tissue sample collections ─────────────────────────────────────────────────

for collection in subject_metadata.get("tissueCollections", []):
    coll_id_str = safe_trim(collection.get("collectionID", str(uuid4())))
    coll_kg_id = nonempty(collection.get("kgId"))

    # ── determine the collection's REAL final UUID first ───────────────────
    # Same fix as SubjectGroup above: this must happen before building any
    # tissue samples below, since each sample's isPartOf link needs to point
    # at whatever UUID the collection actually ends up with.
    try:
        coll_target = instance_for_entry(coll_kg_id, coll_id_str, "TissueSampleCollection")
    except (KGLookupError, RefusedEntryError) as e:
        print(f"DEBUG skipping TissueSampleCollection '{coll_id_str}' entirely to avoid a duplicate "
              f"or a broken isPartOf link: {e}", file=sys.stderr)
        results.append({"tissueSampleCollection": lookup_failed("TissueSampleCollection", coll_id_str, e)})
        refuse_specimen(uuid_of(coll_kg_id) if coll_kg_id else None)
        refuse_members(collection.get("samples"))
        continue

    collection_uuid = coll_target[0] or str(uuid4())
    coll_payload = coll_target[1]
    collection_types = []
    collection_lats = []
    collection_origins = []

    # Resolved ONCE for the whole collection — used for the collection's
    # OWN TissueSampleCollectionState below. NOT passed down to individual
    # samples anymore: a sample's connection to the subject goes only via
    # isPartOf -> this collection, never a direct descendedFrom on the
    # sample's own state (see build_tissue_sample_instance for why).
    coll_linked_subj_id = collection.get("linkedSubjectId")
    coll_linked_state_id = collection.get("linkedSubjectStateId")
    coll_descended_from = (
        resolve_descended_state_uuid(coll_linked_subj_id, coll_linked_state_id)
        if coll_linked_subj_id else None
    )
    # Species/Strain/Sex/Pathology/Age now live ONCE on the collection,
    # inherited from the linked subject — no longer set on individual
    # samples at all (the wizard UI stopped collecting them there).
    coll_subject_raw = find_raw_subject_by_id(coll_linked_subj_id)
    coll_subject_state_raw = resolve_raw_subject_state(
        coll_subject_raw, coll_linked_state_id)

    for sample in collection.get("samples", []):
        # collection samples: NO subject-linked descendedFrom on state[0] —
        # connection to the subject is via isPartOf -> the collection only
        # (see build_tissue_sample_instance's docstring for why). Their own
        # state[1+] still chain to each other normally.
        if write_tissue_sample(sample, collection_uuid=collection_uuid) is None:
            continue

        if nonempty(sample.get("type",          "")):
            collection_types.append(sample["type"])
        if nonempty(sample.get("laterality",    "")):
            collection_lats.append(sample["laterality"])
        if nonempty(sample.get("origin",        "")):
            collection_origins.append(sample["origin"])

    # ── collection-level state (TissueSampleCollectionState) ────────────────
    # A single aggregate state (like SubjectGroupState) — NOT a chain of
    # independently-edited time points anymore. Built from
    # collection.collectionState data (attribute + age range), aggregated
    # in the wizard UI from every member sample's own states. Pathology is
    # still inherited from the linked subject's state, and descendedFrom
    # links to that same state when the collection is linked to one —
    # unlike SubjectGroupState, which has no equivalent provenance concept
    # (a subject group is just a logical grouping, not physically derived
    # from anything, whereas a collection's samples genuinely were
    # extracted from a subject). A collection state loaded from the KG is
    # always written back, with the label it was loaded with.
    inherited_pathology = []
    if coll_subject_state_raw:
        inherited_pathology = [
            p for p in (coll_subject_state_raw.get("disease") or []) + (coll_subject_state_raw.get("diseaseModel") or [])
            if p
        ]

    coll_state_data = collection.get("collectionState") or {}
    cs_kg_id = nonempty(coll_state_data.get("kgId"))
    has_coll_state_data = bool(
        coll_state_data.get("attribute") or
        nonempty(coll_state_data.get("ageMin", "")) or
        nonempty(coll_state_data.get("ageMax", ""))
    )

    written_collection_states = []
    if coll_descended_from or has_coll_state_data or inherited_pathology or cs_kg_id:
        cs_label = (cs_kg_id and nonempty(coll_state_data.get("lookupLabel"))) or coll_id_str + "_state"
        cs_node = {
            "@type":              [f"{T}TissueSampleCollectionState"],
            "lookupLabel":        cs_label,
            "internalIdentifier": cs_label,
            "pathology":          [{"@id": p} for p in inherited_pathology],
        }
        if coll_descended_from:
            cs_node["descendedFrom"] = {"@id": coll_descended_from}
        if coll_state_data.get("attribute"):
            cs_node["attribute"] = as_id_list(coll_state_data["attribute"])

        age_min = nonempty(coll_state_data.get("ageMin", ""))
        age_max = nonempty(coll_state_data.get("ageMax", ""))
        if age_min or age_max:
            age_range = {"@type": f"{T}QuantitativeValueRange"}
            if age_min and nonempty(coll_state_data.get("ageMinUnit", "")):
                age_range["minValue"] = normalize_numeric_value(age_min)
                age_range["minValueUnit"] = {
                    "@id": coll_state_data["ageMinUnit"]}
            if age_max and nonempty(coll_state_data.get("ageMaxUnit", "")):
                age_range["maxValue"] = normalize_numeric_value(age_max)
                age_range["maxValueUnit"] = {
                    "@id": coll_state_data["ageMaxUnit"]}
            if len(age_range) > 1:   # a value without a unit is not uploaded
                cs_node["age"] = age_range

        final_cs_uuid, cs_result = post_or_patch(
            cs_kg_id, str(uuid4()), cs_node, cs_label, "TissueSampleCollectionState",
            linked_state_uuids(coll_payload))
        results.append({"tissueSampleCollectionState": cs_result})
        if final_cs_uuid is not None:
            written_collection_states.append(final_cs_uuid)
        # if final_cs_uuid is None, the failure is already reported in
        # cs_result — the collection itself still gets created, just
        # without this link, rather than blocking the whole collection

    collection_node = {
        "@type":                  [f"{T}TissueSampleCollection"],
        "lookupLabel":            coll_id_str,
        "internalIdentifier":     coll_id_str,
        "quantity":               len(collection.get("samples", [])),
        "numberOfTissueSamples":  len(collection.get("samples", [])),
    }
    coll_links, coll_unlinked = studied_state_links(
        coll_payload, written_collection_states, collection.get("loadedStates"), [cs_kg_id])
    if coll_links:
        collection_node["studiedState"] = coll_links
    # Species/Strain/Sex now come from the linked subject directly — no
    # longer aggregated from samples, since samples don't carry this data
    # anymore (moved to the collection level, inherited from the subject).
    if coll_subject_raw:
        apply_strain_species(collection_node, coll_subject_raw.get(
            "strain", ""), coll_subject_raw.get("species", ""))
        if nonempty(coll_subject_raw.get("bioSex", "")):
            collection_node["biologicalSex"] = [
                {"@id": coll_subject_raw["bioSex"]}]

    if collection_types:
        collection_node["type"] = [{"@id": t} for t in set(collection_types)]
    if collection_lats:
        collection_node["laterality"] = [{"@id": l}
                                         for l in set(collection_lats)]
    if collection_origins:
        collection_node["origin"] = [{"@id": o}
                                     for o in set(collection_origins)]

    coll_remarks = nonempty(collection.get("additionalRemarks", ""))
    if coll_remarks:
        collection_node["additionalRemarks"] = coll_remarks

    # collection_uuid was already confirmed above (new or existing) — post
    # or patch using that SAME uuid, so it matches what the tissue samples
    # above already linked to via isPartOf.
    _, coll_result = write_entry(coll_target, collection_uuid, collection_node, bool(coll_kg_id))
    results.append({"tissueSampleCollection": coll_result})
    if "error" not in coll_result:
        report_unlinked(coll_unlinked, collection.get("loadedStates"), "TissueSampleCollectionState",
                        "tissue sample collection", coll_id_str)
        record_written("collection", collection, collection_uuid,
                       [(None, written_collection_states[0], cs_label)] if written_collection_states else [])

    specimen_list.append({"@id": KG_PREFIX + collection_uuid})
    print(
        f"DEBUG posted TissueSampleCollection '{coll_id_str}' with {len(collection.get('samples', []))} samples", file=sys.stderr)

# ── 6. attach all specimen to DatasetVersion ──────────────────────────────────
# studiedSpecimen becomes the specimens the form wrote, plus the specimens it
# links to now that the form has but could not write (refused_specimens): a
# specimen that was not written keeps its link. When a specimen was not
# written and its instance is not known, every current link is kept. The
# specimens no longer linked are listed in unlinked_report. A form without
# specimens leaves studiedSpecimen as it is.


def specimens_unlinked_from_dsv(before_uuids, after_uuids):
    report = []
    for u in before_uuids:
        if u in after_uuids:
            continue
        try:
            inst = get_instance(u) or {}
        except KGLookupError:
            inst = {}
        types = [t.split("/")[-1] for t in as_list(inst.get("@type"))]
        report.append({"type": types[0] if types else "", "id": KG_PREFIX + u,
                       "label": inst.get(V + "lookupLabel") or "", "unlinkedFrom": "dataset version"})
    return report


def studied_specimen_links(before_uuids, written_uuids):
    """The studiedSpecimen to write, and the current links kept for specimens that were not written."""
    links = list(dict.fromkeys(written_uuids))
    kept = [u for u in before_uuids if u not in links and (specimen_unknown_failure or u in refused_specimens)]
    return links + kept, kept


if specimen_list:
    written_specimens = [uuid_of(link["@id"]) for link in specimen_list]
    try:
        dsv_before = get_instance(dsv_id) or {}
    except KGLookupError as e:
        print(f"DEBUG could not read the specimens of the dataset version before replacing them: {e}",
              file=sys.stderr)
        dsv_before = None
    if dsv_before is None and (refused_specimens or specimen_unknown_failure):
        # the links of the specimens that were not written cannot be kept without knowing them
        results.append({"attachSpecimen": {
            "error": "The specimens of the dataset version were not updated: some specimens of the form were "
                     "not written, and the dataset version could not be read to keep their links. "
                     "Please retry the submission.",
            "skipped": True,
        }})
    else:
        before_specimens = [uuid_of(link["@id"]) for link in as_list((dsv_before or {}).get(V + "studiedSpecimen"))
                            if isinstance(link, dict) and link.get("@id")]
        links, kept = studied_specimen_links(before_specimens, written_specimens)
        attach_result = KG_patch(dsv_id, {"studiedSpecimen": [{"@id": KG_PREFIX + u} for u in links]},
                                 space=dsv_space)
        results.append({"attachSpecimen": attach_result})
        if kept:
            results.append({"keptSpecimenLinks": {
                "kept": [KG_PREFIX + u for u in kept],
                "note": "These specimens were not written, so the dataset version keeps its links to them.",
            }})
        if "error" not in attach_result:
            unlinked_report.extend(specimens_unlinked_from_dsv(before_specimens, set(links)))
        print(f"DEBUG attached {len(links)} specimen to DatasetVersion ({len(kept)} kept)", file=sys.stderr)

# ── 7. delete what the person removed in the form ────────────────────────────
# The form remembers the KG instances it has held (kgLoaded) and sends those it no longer holds as
# subjectMetadata.removedKg: [{kgId, label, kind}]. Only these are deleted, never anything the form did not hold.
# An instance is deleted when it is a specimen or a specimen state of this dataset's collab space, was not written in
# this submission, and nothing that is not itself being deleted still links to it. Instances that something still links
# to are kept and reported with the reason. Referrers are asked for again (the KG updates its neighbours a moment
# after a write), so a link that this submission has just removed does not block the deletion.

SPECIMEN_TYPES = {f"{T}{name}" for name in (
    "Subject", "SubjectState", "SubjectGroup", "SubjectGroupState",
    "TissueSample", "TissueSampleState", "TissueSampleCollection", "TissueSampleCollectionState")}
deleted_report = []
not_deleted_report = []


def inbound_referrers(instance_uuid):
    """The uuids of the instances that link to this one (the KG's neighbours)."""
    headers = {"accept": "*/*", "Authorization": "Bearer " + personal_token}
    resp = kg_get_with_retry(f"{KG_API}{instance_uuid}/neighbors?stage=IN_PROGRESS", headers, not_found_ok=True)
    if resp.status_code == 404:
        return []
    return [item["id"].split("/")[-1] for item in (resp.json().get("data", {}).get("inbound") or []) if item.get("id")]


def still_links_to(referrer_uuid, target_uuid):
    try:
        payload = get_instance(referrer_uuid)
    except KGLookupError:
        return True          # cannot tell: do not delete
    return payload is not None and target_uuid in json.dumps(payload)


def delete_removed_instances(removed):
    written_now = {u for entry in written_entries
                   for u in [uuid_of(entry.get("kgId", ""))] + [uuid_of(st.get("kgId", "")) for st in entry.get("states", [])]}
    pending = {}
    for item in removed:
        kg_id = (item or {}).get("kgId")
        if not (isinstance(kg_id, str) and kg_id.startswith(KG_PREFIX)):
            continue
        u = uuid_of(kg_id)
        label = (item.get("label") or "")
        if u in written_now:
            not_deleted_report.append({"id": kg_id, "label": label, "type": item.get("kind", ""),
                                       "reason": "It was written again in this submission."})
        else:
            pending[u] = {"id": kg_id, "label": label, "type": item.get("kind", "")}
    gone = set()
    blockers = {}
    progress = True
    while pending and progress:
        progress = False
        for u in list(pending):
            info = pending[u]
            try:
                inst = get_instance(u)
                if inst is None:
                    deleted_report.append({**info, "note": "was already gone"})
                    gone.add(u); del pending[u]; progress = True
                    continue
                types = set(as_list(inst.get("@type")))
                if not types & SPECIMEN_TYPES:
                    not_deleted_report.append({**info, "reason": "It is not a subject, tissue sample or one of their states."})
                    del pending[u]; continue
                space = inst.get(_META_SPACE)
                if space != dsv_space:
                    not_deleted_report.append({**info, "reason": "It is in another space than this dataset's collab space."})
                    del pending[u]; continue
                info["type"] = next(iter(types & SPECIMEN_TYPES)).split("/")[-1]
                found = [r for r in inbound_referrers(u) if r not in gone and r != u and still_links_to(r, u)]
                if found:
                    blockers[u] = found
                    continue
                headers = {"accept": "*/*", "Authorization": "Bearer " + personal_token}
                resp = rq.delete(url=f"{KG_API}{u}", headers=headers)
                print(f"DEBUG DELETE {u} → {resp.status_code}", file=sys.stderr)
                if resp.ok or resp.status_code == 404:
                    deleted_report.append(info)
                    gone.add(u); del pending[u]; progress = True
                else:
                    _writes["failed"] += 1
                    not_deleted_report.append({**info, "reason": f"The KG answered {resp.status_code} when it was asked to delete it."})
                    del pending[u]
            except KGLookupError as e:
                not_deleted_report.append({**info, "reason": "The KG could not be asked: " + str(e)[:120]})
                del pending[u]
    for u, info in pending.items():
        names = []
        for r in blockers.get(u, []):
            try:
                inst = get_instance(r) or {}
            except KGLookupError:
                inst = {}
            names.append(inst.get(V + "lookupLabel") or r)
        not_deleted_report.append({**info, "reason": "Still linked from: " + ", ".join(names or ["another instance"]) + "."})


removed_kg = (data.get("subjectMetadata") or {}).get("removedKg") or []
if removed_kg:
    delete_removed_instances(removed_kg)
    print(f"DEBUG deleted {len(deleted_report)}, kept {len(not_deleted_report)} of {len(removed_kg)} removed instances",
          file=sys.stderr)

# ── done ──────────────────────────────────────────────────────────────────────

# ── report incomplete uploads ─────────────────────────────────────────────────
# Items the script skipped or could not write (KG 500s, lookups that could not
# be confirmed, failed creations) are recorded in `results` as {"error": ...}.
# Surface them at the top level so the caller can tell a COMPLETE upload from a
# PARTIAL one instead of reporting both as success.


def collect_failures(node, path=""):
    found = []
    if isinstance(node, dict):
        err = node.get("error")
        if err:
            item = {"where": path or "(root)", "error": str(err)[:300]}
            for k in ("status", "space", "instance"):
                if node.get(k) is not None:
                    item[k] = node[k]
            found.append(item)
        for k, v in node.items():
            if k in ("error", "detail"):
                continue
            found.extend(collect_failures(v, f"{path}/{k}" if path else k))
    elif isinstance(node, list):
        for i, v in enumerate(node):
            found.extend(collect_failures(v, f"{path}[{i}]"))
    return found


failures = collect_failures(results)
if failures:
    print(f"DEBUG UPLOAD INCOMPLETE: {len(failures)} item(s) failed or were skipped",
          file=sys.stderr)
print(json.dumps({"results": results,
                  "unlinked": unlinked_report,
                  "deleted": deleted_report,
                  "notDeleted": not_deleted_report,
                  "writtenEntries": written_entries,
                  "partial": bool(failures),
                  "failures": failures,
                  "written": _writes["ok"],
                  "uploader": uploader,
                  "space": dsv_space}))
