"""
End-to-end checks for the membership features (Dec 2026) against the LOCAL
stack started by start-stack.sh: public form with From/To and live price,
employee and admin creation, calculator, durations, admin edits.

    E2E_WORK_DIR=... PGHOST=... python3 scripts/e2e/memberships_e2e.py [screenshot_dir]
"""
import base64
import json
import os
import subprocess
import sys

from playwright.sync_api import expect, sync_playwright

BASE = "http://localhost:3100"
WORK = os.environ["E2E_WORK_DIR"]
SHOTS = sys.argv[1] if len(sys.argv) > 1 else None
TOKENS = json.load(open(os.path.join(WORK, "env.json")))
PSQL = ["psql", "-h", os.environ["PGHOST"], "-p", os.environ.get("PGPORT", "54329"), "-U", "postgres", "-d", "flag_e2e", "-tAX", "-c"]
ADMIN = ("00000000-0000-0000-0000-0000000000a1", "admin@e2e.test")
EMPLOYEE = ("00000000-0000-0000-0000-0000000000e1", "employee@e2e.test")
results = []


def sql(q):
    return subprocess.check_output(PSQL + [q], text=True).strip()


def session_cookie(token, user_id, email):
    session = {
        "access_token": token, "token_type": "bearer", "expires_in": 3600 * 24 * 365, "expires_at": 4102444800,
        "refresh_token": "e2e-refresh",
        "user": {"id": user_id, "email": email, "aud": "authenticated", "role": "authenticated", "app_metadata": {}, "user_metadata": {}},
    }
    value = "base64-" + base64.urlsafe_b64encode(json.dumps(session).encode()).decode().rstrip("=")
    return {"name": "sb-localhost-auth-token", "value": value, "url": BASE}


def check(name, fn):
    try:
        fn()
        results.append((name, True, ""))
        print("PASS", name)
    except Exception as e:  # noqa: BLE001 - report every failure and keep going
        results.append((name, False, str(e)))
        print("FAIL", name, "-", (str(e).splitlines() or [repr(e)])[0][:300])


def shot(page, name):
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS, f"{name}.png"), full_page=True)


def new_context(browser, **kw):
    ctx = browser.new_context(**kw)
    ctx.add_init_script("sessionStorage.setItem('the-flag:splash-shown', '1')")  # skip the splash screen
    return ctx


def choose(page, label, option):
    page.get_by_role("combobox", name=label, exact=True).click()
    page.get_by_role("option", name=option, exact=True).click()


def set_people(page, n):
    current = int(page.locator("[aria-live=polite]").first.inner_text())
    button = "Increase the number of people" if n > current else "Decrease the number of people"
    for _ in range(abs(n - current)):
        page.get_by_role("button", name=button).click()


# Fresh state for re-runs: the durations test turns 6 Months on.
sql("update membership_durations set is_active = false where code in ('6months', '1year')")

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])

    # ------------------------------------------------------------ public form
    page = new_context(browser, viewport={"width": 1280, "height": 900}).new_page()

    def public_form():
        page.goto(f"{BASE}/application-form")
        page.get_by_role("combobox", name="Duration", exact=True).click()
        options = page.get_by_role("option").all_inner_texts()
        page.keyboard.press("Escape")
        assert "1 Year" not in options and "6 Months" not in options, options
        assert page.get_by_label("Nationality").count() == 0 and page.get_by_label("Email").count() == 0
        page.locator("#start_date").fill("2027-03-01")
        expect(page.get_by_text("To 07 Mar 2027 (inclusive)")).to_be_visible()
        set_people(page, 3)
        # clubhouse only, week: pack for two 1,800 + additional 450 = 2,250 + 14% = 2,565
        expect(page.get_by_text("2,565.00 EGP").first).to_be_visible(timeout=10000)
        page.locator("#full_name").fill("Public Person")
        page.locator("#unit_number").fill("P-200")
        page.locator("#partner_name").fill("Public Partner")
        page.locator("#person-0-name").fill("Kid Public")
        shot(page, "01-public-form")
        page.get_by_role("button", name="Submit application").click()
        expect(page.get_by_text("Public Person").first).to_be_visible(timeout=15000)
        row = sql("select start_date || '|' || persons_count || '|' || coalesce(nationality,'-') from applications where full_name = 'Public Person' order by created_at desc limit 1")
        assert row == "2027-03-01|3|-", row
        shot(page, "02-public-success")

    check("public form: durations, From/To, price, submit", public_form)

    # ------------------------------------------------------------ employee
    ctx = new_context(browser, viewport={"width": 1280, "height": 900})
    ctx.add_cookies([session_cookie(TOKENS["employee"], *EMPLOYEE)])
    emp = ctx.new_page()

    def employee_page():
        emp.goto(f"{BASE}/dashboard/applications")
        expect(emp.get_by_role("heading", name="Price lists")).to_be_visible()
        expect(emp.get_by_role("link", name="New application")).to_be_visible()
        assert emp.get_by_role("button", name="Calculator").count() == 0
        assert emp.get_by_role("table").count() == 0
        shot(emp, "03-employee-applications")
        emp.goto(f"{BASE}/dashboard/applications/export")
        assert "/dashboard/applications/export" not in emp.url, emp.url

    check("employee: price lists + new only, no list/export", employee_page)

    def employee_create():
        emp.goto(f"{BASE}/dashboard/applications/new")
        assert emp.get_by_text("Additional only (no pack)").count() == 0
        emp.locator("#start_date").fill("2027-04-01")
        set_people(emp, 3)
        emp.locator("#full_name").fill("Emp Created")
        emp.locator("#unit_number").fill("E-300")
        emp.locator("#partner_name").fill("Emp Partner")
        emp.locator("#person-0-name").fill("Emp Kid")
        assert emp.locator("#person-0-period").count() == 0  # no per-person duration for employees
        emp.get_by_role("button", name="Create application").click()
        expect(emp.get_by_text("Emp Created").first).to_be_visible(timeout=15000)
        row = sql("select created_by_email_snapshot || '|' || persons_count from applications where full_name = 'Emp Created' order by created_at desc limit 1")
        assert row == "employee@e2e.test|3", row

    check("employee: creates an application", employee_create)

    # ------------------------------------------------------------ admin
    actx = new_context(browser, viewport={"width": 1366, "height": 900})
    actx.add_cookies([session_cookie(TOKENS["admin"], *ADMIN)])
    adm = actx.new_page()

    def admin_calculator():
        adm.goto(f"{BASE}/dashboard/applications")
        adm.get_by_role("button", name="Calculator").click()
        dialog = adm.get_by_role("dialog")
        choose(adm, "Duration", "1 Month")
        dialog.get_by_role("button", name="Add additional people").click()
        dialog.locator("[id$='-type']").nth(1).click()
        adm.get_by_role("option", name="Clubhouse Only", exact=True).click()
        dialog.locator("[id$='-period']").nth(1).click()
        adm.get_by_role("option", name="Week", exact=True).click()
        # C&B month pack for two 8,550 + clubhouse week additional 450 = 9,000 -> 10,260 incl. VAT
        expect(dialog.get_by_text("10,260.00 EGP")).to_be_visible(timeout=10000)
        shot(adm, "04-admin-calculator")
        adm.keyboard.press("Escape")

    check("admin: calculator mixed pack + additional", admin_calculator)

    def admin_durations():
        adm.goto(f"{BASE}/dashboard/applications")
        adm.get_by_role("button", name="Durations").click()
        adm.get_by_role("switch", name="Offer 6 Months").click()
        shot(adm, "05-admin-durations")
        adm.get_by_role("button", name="Save").click()
        expect(adm.get_by_text("Durations saved.")).to_be_visible(timeout=10000)
        assert sql("select is_active from membership_durations where code = '6months'") == "t"
        assert sql("select updated_by_email_snapshot from membership_durations where code = '6months'") == "admin@e2e.test"

    check("admin: shows a hidden duration", admin_durations)

    def admin_create_mixed():
        adm.goto(f"{BASE}/dashboard/applications/new")
        choose(adm, "Membership", "Clubhouse & Beach")
        choose(adm, "Duration", "1 Month")
        adm.locator("#start_date").fill("2027-05-01")
        set_people(adm, 3)
        adm.locator("#full_name").fill("Admin Mixed")
        adm.locator("#unit_number").fill("M-400")
        adm.locator("#partner_name").fill("Admin Partner")
        adm.locator("#person-0-name").fill("Week Kid")
        adm.locator("#person-0-type").click()
        adm.get_by_role("option", name="Clubhouse Only", exact=True).click()
        adm.locator("#person-0-period").click()
        adm.get_by_role("option", name="Week", exact=True).click()
        adm.locator("#person-0-start").fill("2027-05-28")  # ends 3 Jun: outside the pack
        adm.get_by_role("button", name="Create application").click()
        expect(adm.get_by_text("These dates must fall inside the pack’s dates.")).to_be_visible(timeout=10000)
        adm.locator("#person-0-start").fill("2027-05-10")
        expect(adm.get_by_text("10,260.00 EGP").first).to_be_visible(timeout=10000)
        shot(adm, "06-admin-new-mixed")
        adm.get_by_role("button", name="Create application").click()
        expect(adm.get_by_text("Admin Mixed").first).to_be_visible(timeout=15000)
        row = sql("select additional_persons -> 0 ->> 'period' || '|' || (additional_persons -> 0 ->> 'start_date') from applications where full_name = 'Admin Mixed' order by created_at desc limit 1")
        assert row == "week|2027-05-10", row

    check("admin: per-person duration/type/dates with date rule", admin_create_mixed)

    def admin_review():
        adm.goto(f"{BASE}/dashboard/applications?search=Admin%20Mixed")
        adm.get_by_role("button", name="Review").first.click()
        sheet = adm.get_by_role("dialog")
        expect(sheet.get_by_text("01 May 2027 → 31 May 2027")).to_be_visible(timeout=10000)
        expect(sheet.get_by_text("10,260.00 EGP")).to_be_visible(timeout=10000)
        shot(adm, "07-admin-overview")

    check("admin: overview shows dates and price", admin_review)

    browser.close()

failed = [r for r in results if not r[1]]
print(f"\n{len(results) - len(failed)}/{len(results)} passed")
sys.exit(1 if failed else 0)
