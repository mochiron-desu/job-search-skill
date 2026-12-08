#!/usr/bin/env python3
import argparse
import json
import math
import re
from pathlib import Path

DEFAULT_PROFILE_PATH = Path.home() / ".config" / "job-search" / "profile.json"

MODE_WEIGHTS = {
    "fullstack": {
        "Node.js": (r"\bnode\.?js\b", 8),
        "TypeScript": (r"\btypescript\b", 7),
        "GraphQL": (r"\bgraphql\b|\bapollo\b", 8),
        "PostgreSQL": (r"\bpostgres(?:ql)?\b", 7),
        "Python": (r"\bpython\b", 6),
        "FastAPI": (r"\bfastapi\b", 7),
        "Azure": (r"\bazure\b", 5),
        "ADF": (r"\bdata factory\b|\badf\b", 6),
        "Kubernetes": (r"\bkubernetes\b|\baks\b|\bk8s\b", 5),
        "Docker": (r"\bdocker\b", 4),
        "Redis": (r"\bredis\b", 6),
        "React": (r"\breact(?:\.?js)?\b", 6),
        "Next.js": (r"\bnext\.?js\b", 6),
        "JavaScript": (r"\bjavascript\b", 5),
        "Express": (r"\bexpress(?:\.?js)?\b", 6),
        "Microservices": (r"\bmicroservices\b", 4),
        "Full Stack": (r"\bfull\s*stack\b", 5),
        "MongoDB": (r"\bmongodb\b", 4),
        "Elasticsearch": (r"\belasticsearch\b", 5),
        "GenAI/LLM": (r"\bllm\b|\bgenai\b|\bgenerative ai\b|\blangchain\b", 4),
    },
    "backend": {
        "Node.js": (r"\bnode\.?js\b", 9),
        "TypeScript": (r"\btypescript\b", 7),
        "GraphQL": (r"\bgraphql\b|\bapollo\b", 9),
        "PostgreSQL": (r"\bpostgres(?:ql)?\b", 8),
        "Python": (r"\bpython\b", 7),
        "FastAPI": (r"\bfastapi\b", 8),
        "Redis": (r"\bredis\b", 7),
        "Express": (r"\bexpress(?:\.?js)?\b", 7),
        "Microservices": (r"\bmicroservices\b", 6),
        "Backend": (r"\bback[\s-]*end\b", 6),
        "Azure": (r"\bazure\b", 5),
        "ADF": (r"\bdata factory\b|\badf\b", 6),
        "Docker/K8s": (r"\bdocker\b|\bkubernetes\b|\baks\b", 5),
        "MongoDB": (r"\bmongodb\b", 4),
        "Elasticsearch": (r"\belasticsearch\b", 5),
        "Golang": (r"\bgolang\b", 4),
    },
    "ai": {
        "Python": (r"\bpython\b", 8),
        "FastAPI": (r"\bfastapi\b", 7),
        "GenAI/LLM": (r"\bllm\b|\bgenai\b|\bgenerative ai\b|\blangchain\b|\blanggraph\b|\brag\b|\bagentic\b", 9),
        "TypeScript": (r"\btypescript\b", 6),
        "Node.js": (r"\bnode\.?js\b", 6),
        "Azure": (r"\bazure\b", 5),
        "Docker/K8s": (r"\bdocker\b|\bkubernetes\b", 4),
        "React/Next": (r"\breact(?:\.?js)?\b|\bnext\.?js\b", 4),
    },
    "cloud": {
        "Azure": (r"\bazure\b", 8),
        "ADF": (r"\bdata factory\b|\badf\b", 8),
        "Kubernetes": (r"\bkubernetes\b|\baks\b|\bk8s\b", 8),
        "Docker": (r"\bdocker\b", 6),
        "CI/CD": (r"\bci/?cd\b", 5),
        "PostgreSQL": (r"\bpostgres(?:ql)?\b", 6),
        "Python": (r"\bpython\b", 5),
        "Node.js": (r"\bnode\.?js\b", 5),
    },
    "custom": {},
}

NEG_WEIGHTS = {
    "Java": (r"\bjava\b", -8),
    "Spring Boot": (r"\bspring\s*boot\b", -8),
    "SAP": (r"\bsap\b", -8),
    "Mainframe": (r"\bmainframe\b|\bcobol\b", -10),
    ".NET/C#": (r"\b\.net\b|\bc#\b|\basp\.net\b", -8),
    "CRM/ERP": (r"\bsalesforce\b|\bservicenow\b|\bworkday\b|\bpega\b", -10),
    "QA/Testing": (r"\btesting\b|\bselenium\b|\bqa\b|\bautomation test\b", -6),
    "Angular": (r"\bangular\b", -5),
    "PHP/Ruby": (r"\bphp\b|\bruby\b", -7),
    "iOS/Android": (r"\bios\b|\bswift\b|\bkotlin\b", -6),
}

LOCATION_ALIASES = {
    "bengaluru": ["bengaluru", "bangalore"],
    "bangalore": ["bengaluru", "bangalore"],
    "gurugram": ["gurugram", "gurgaon"],
    "gurgaon": ["gurugram", "gurgaon"],
    "mumbai": ["mumbai", "navi mumbai", "thane"],
    "delhi": ["delhi", "new delhi", "ncr", "noida", "gurugram"],
    "remote": ["remote", "work from home", "wfh"],
}


def load_profile(path: Path) -> dict:
    if path and path.exists():
        return json.loads(path.read_text())
    return {}


def load_excluded_ids(paths: list[str]) -> set[str]:
    excluded: set[str] = set()
    for p in paths:
        fp = Path(p)
        if not fp.exists():
            continue
        data = json.loads(fp.read_text())
        if isinstance(data, list):
            for item in data:
                if isinstance(item, dict):
                    jid = item.get("jobId") or item.get("id")
                    if jid is not None:
                        excluded.add(str(jid))
                elif item is not None:
                    excluded.add(str(item))
        elif isinstance(data, dict):
            for item in data.get("applyDetails", []):
                if item.get("jobId") is not None:
                    excluded.add(str(item["jobId"]))
            for item in data.get("applied", []):
                if isinstance(item, dict) and (item.get("jobId") or item.get("id")):
                    excluded.add(str(item.get("jobId") or item.get("id")))
            for item in data.get("excluded_ids", []):
                excluded.add(str(item))
    return excluded


def normalize_job(raw, source):
    if source == "naukri":
        ph = {p.get("type"): p.get("label") for p in raw.get("placeholders", [])}
        desc = re.sub(r"<[^>]+>", " ", str(raw.get("jobDescription") or "")).strip()
        if raw.get("companyApplyJob") or raw.get("applyRedirectUrl") or raw.get("companyApplyUrl"):
            apply_type = "external"
        elif raw.get("walkinJob"):
            apply_type = "walkin"
        elif raw.get("questionnaireIdPresent"):
            apply_type = "internal_questionnaire"
        else:
            apply_type = "internal_direct"
        return {
            "id": str(raw.get("jobId") or ""),
            "source": "naukri",
            "title": str(raw.get("title") or ""),
            "company": str(raw.get("companyName") or ""),
            "min_exp": raw.get("minimumExperience"),
            "exp": str(ph.get("experience", "")),
            "salary": str(ph.get("salary", "")),
            "location": str(ph.get("location", "")),
            "posted": str(raw.get("footerPlaceholderLabel") or ""),
            "apply_type": apply_type,
            "skills": str(raw.get("tagsAndSkills") or ""),
            "desc": desc,
            "diversity": str(raw.get("diversityTagText") or ""),
            "url": "https://www.naukri.com" + str(raw.get("jdURL") or ""),
        }
    elif source == "linkedin":
        desc = str(raw.get("desc") or "").strip()
        m = re.search(r"\b(\d+)\s*(?:\+|[-–]|to)\s*(?:\d+\s*)?years?\b", desc, re.I)
        min_exp = float(m.group(1)) if m else None
        exp_str = m.group(0) if m else "Not listed"
        easy = " [Easy Apply]" if raw.get("easyApply") else ""
        return {
            "id": str(raw.get("id") or ""),
            "source": "linkedin",
            "title": str(raw.get("title") or ""),
            "company": str(raw.get("company") or ""),
            "min_exp": min_exp,
            "exp": exp_str + easy,
            "salary": "Not disclosed",
            "location": str(raw.get("location") or ""),
            "posted": str(raw.get("posted") or ""),
            "apply_type": "easy_apply" if raw.get("easyApply") else "external",
            "skills": "",
            "desc": desc,
            "diversity": "",
            "url": str(raw.get("url") or ""),
        }
    elif source == "instahyre":
        job = raw.get("job") or {}
        emp = raw.get("employer") or {}
        det = raw.get("job_detail") or {}
        locs = det.get("locations") or job.get("locations") or ""
        loc = ", ".join(str(x) for x in locs) if isinstance(locs, list) else str(locs)
        kw_list = det.get("keywords") or job.get("keywords") or []
        kw = " ".join(str(k) for k in kw_list)
        wmin = det.get("workex_min")
        wmax = det.get("workex_max")
        if wmin is not None or wmax is not None:
            exp_str = f"{wmin if wmin is not None else 0}-{wmax if wmax is not None else '?'} Yrs"
        else:
            exp_str = "Internship" if job.get("is_internship") else "Matched"
        funcs = ", ".join(str(f) for f in (det.get("agency_function_names") or []))
        raw_desc = det.get("description") or ""
        clean_desc = re.sub(r"<[^>]+>", " ", str(raw_desc))
        clean_desc = re.sub(r"\s+", " ", clean_desc).strip()
        note = str(emp.get("instahyre_note_short") or emp.get("instahyre_note") or "")
        desc_parts = [p for p in [f"Function: {funcs}" if funcs else "", clean_desc, note] if p]
        recruiter_co = det.get("recruiter_company_name") or ""
        posted = "Applied" if det.get("applied_on") else (f"via {recruiter_co}" if recruiter_co and recruiter_co.lower() != str(job.get("hiring_company_name") or "").lower() else "")
        return {
            "id": str(job.get("id") or raw.get("id") or ""),
            "source": "instahyre",
            "title": str(det.get("title") or job.get("title") or job.get("candidate_title") or ""),
            "company": str(det.get("hiring_company_name") or job.get("hiring_company_name") or emp.get("company_name") or ""),
            "min_exp": wmin,
            "exp": exp_str,
            "salary": "Not disclosed",
            "location": loc,
            "posted": posted,
            "apply_type": "already_applied" if det.get("applied_on") else "internal_direct",
            "skills": kw,
            "desc": " | ".join(desc_parts),
            "diversity": "diversity" if emp.get("show_diversity_employer_icon") else "",
            "url": "https://www.instahyre.com" + str(job.get("opportunity_url") or ""),
        }
    else:
        return {
            "id": str(raw.get("referenceCode") or raw.get("postingId") or ""),
            "title": str(raw.get("postingTitle") or ""),
            "company": str(raw.get("company") or "Infosys Limited"),
            "min_exp": raw.get("minExperienceLevel"),
            "exp": f"{raw.get('minExperienceLevel')}-{raw.get('maxExperienceLevel')} Yrs",
            "salary": "Not disclosed",
            "location": str(raw.get("location") or "").strip(),
            "posted": str(raw.get("createdOn") or ""),
            "skills": f"{raw.get('preferredSkills') or ''} {raw.get('technicalRequirement') or ''}".strip(),
            "desc": f"{raw.get('rolesResponsibilities') or ''} {raw.get('postingDescription') or ''}".strip(),
            "diversity": "",
            "url": f"Ref: {raw.get('referenceCode')}",
        }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", nargs="+", required=True)
    parser.add_argument("--profile", default=str(DEFAULT_PROFILE_PATH))
    parser.add_argument("--source", choices=["naukri", "infosys", "linkedin", "instahyre", "auto"], default="auto")
    parser.add_argument("--mode", choices=list(MODE_WEIGHTS.keys()), default=None)
    parser.add_argument("--max-min-exp", type=float, default=None)
    parser.add_argument("--location", default=None)
    parser.add_argument("--exclude-applied", nargs="*", default=[])
    parser.add_argument("--exclude-diversity", action="store_true", default=None)
    parser.add_argument("--top", type=int, default=20)
    parser.add_argument("--export-json", default=None, help="Optional path to export ranked jobs as JSON")
    args = parser.parse_args()

    profile = load_profile(Path(args.profile).expanduser())
    mode = args.mode or profile.get("default_mode") or "fullstack"
    yoe = profile.get("years_of_experience")
    max_min_exp = args.max_min_exp if args.max_min_exp is not None else (float(yoe) + 1.5 if yoe is not None else 4.0)
    exclude_diversity = args.exclude_diversity if args.exclude_diversity is not None else bool(profile.get("exclude_diversity", False))

    if args.location is not None:
        loc_terms = [x.strip().lower() for x in args.location.split(",") if x.strip()]
    else:
        loc_terms = [str(x).strip().lower() for x in profile.get("preferred_locations", []) if str(x).strip()]

    expanded_locs = set()
    for term in loc_terms:
        expanded_locs.update(LOCATION_ALIASES.get(term, [term]))

    pos_weights = dict(MODE_WEIGHTS[mode])
    for name, spec in profile.get("positive_weights", {}).items():
        if isinstance(spec, dict) and "pattern" in spec and "weight" in spec:
            pos_weights[name] = (spec["pattern"], float(spec["weight"]))

    neg_weights = dict(NEG_WEIGHTS) if mode != "custom" else {}
    for name, spec in profile.get("negative_weights", {}).items():
        if isinstance(spec, dict) and "pattern" in spec and "weight" in spec:
            neg_weights[name] = (spec["pattern"], float(spec["weight"]))
    if mode == "backend":
        neg_weights["Frontend-only"] = (r"\bfront[\s-]*end\b|\bcss3?\b|\bhtml5?\b|\bsvelte\b", -6)

    excluded_ids = load_excluded_ids(args.exclude_applied)
    seen = set()
    scored = []

    exp_low = max(0, math.floor(float(yoe)) - 1) if yoe is not None else 1
    exp_high = math.ceil(float(yoe)) + 1 if yoe is not None else 3

    for path in args.input:
        data = json.loads(Path(path).read_text())
        if isinstance(data, dict) and data.get("source") == "linkedin":
            src = "linkedin" if args.source == "auto" else args.source
            raw_jobs = data.get("jobs", [])
        elif isinstance(data, dict) and "jobDetails" in data:
            src = "naukri" if args.source == "auto" else args.source
            raw_jobs = data["jobDetails"]
        elif isinstance(data, dict) and "objects" in data:
            src = "instahyre" if args.source == "auto" else args.source
            raw_jobs = data["objects"]
        elif isinstance(data, list):
            src = "infosys" if args.source == "auto" else args.source
            raw_jobs = data
        else:
            continue

        for raw in raw_jobs:
            job = normalize_job(raw, src)
            if not job["id"] or job["id"] in seen or job["id"] in excluded_ids:
                continue
            if exclude_diversity and job["diversity"]:
                continue
            seen.add(job["id"])

            min_exp = job["min_exp"]
            if min_exp is not None and float(min_exp) > max_min_exp:
                continue

            blob = f"{job['title']} {job['skills']} {job['desc']}".lower()
            tlow = job["title"].lower()
            sc = 0.0
            matched, penalties = [], []

            for name, (pat, w) in pos_weights.items():
                if re.search(pat, blob):
                    sc += w * (1.5 if re.search(pat, tlow) else 1.0)
                    matched.append(name)
            for name, (pat, w) in neg_weights.items():
                if re.search(pat, blob):
                    sc += w * (1.5 if re.search(pat, tlow) else 1.0)
                    penalties.append(name)

            loc_low = job["location"].lower()
            if expanded_locs and any(term in loc_low for term in expanded_locs):
                sc += 4
            if min_exp is not None and exp_low <= float(min_exp) <= exp_high:
                sc += 3

            scored.append((sc, matched, penalties, job))

    scored.sort(key=lambda x: x[0], reverse=True)
    if args.export_json:
        exported = [
            {
                "score": round(sc, 2),
                "matched": m,
                "penalties": p,
                **job,
            }
            for sc, m, p, job in scored[: args.top]
        ]
        Path(args.export_json).write_text(json.dumps(exported, indent=2))
    print(f"Matched {len(scored)} jobs (mode={mode}, max_min_exp={max_min_exp}). Top {args.top}:\n")
    for idx, (sc, m, p, job) in enumerate(scored[: args.top], 1):
        apply_tag = f" | Apply: {job['apply_type']}" if job.get("apply_type") else ""
        print(f"{idx}. [{sc:.1f}] {job['title']} @ {job['company']} | Exp: {job['exp']} | Sal: {job['salary']} | Loc: {job['location']} | {job['posted']}{apply_tag}")
        print(f"   Matched: {m} | Penalties: {p}")
        print(f"   URL: {job['url']}")
        print(f"   Desc: {job['desc'][:200]}")


if __name__ == "__main__":
    main()
