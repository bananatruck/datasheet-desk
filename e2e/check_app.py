"""Browser test for the built site: python3 e2e/check_app.py [--large-mb 50]

Serves dist/ under /datasheet-desk/, drives headless Chromium with Playwright, and checks:
the landing page (its table marks the leaky sample's columns, its proofs fill in, its link opens the app), the privacy
page's promises (one host, nothing stored, files checked offline), then in the app at /app/ the three samples, changing the target, saving the datasheet, the layout at 1440 and 390 pixels wide,
and that a large generated file is parsed without blocking the page.
Set CHROMIUM_PATH to use a specific Chromium build.
"""
import argparse
import functools
import http.server
import os
import pathlib
import subprocess
import sys
import tempfile
import threading

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
MAX_FRAME_GAP_MS = 250
failures = []


def check(cond, label):
    print(("ok   " if cond else "FAIL ") + label, flush=True)
    if not cond:
        failures.append(label)


def serve(tmp):
    site = pathlib.Path(tmp) / "site"
    site.mkdir()
    (site / "datasheet-desk").symlink_to(ROOT / "dist")
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass

    handler = functools.partial(Quiet, directory=str(site))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_address[1]}/datasheet-desk/"


def probe_cell(page, column):
    """The probe column's cell in the score table row of one column (the table may be collapsed)."""
    row = page.locator("details.scores tbody tr").filter(has=page.locator(f'th:text-is("{column}")'))
    return row.locator("td").nth(3).text_content()


def counts(page):
    return page.locator(".counts").inner_text().replace("\n", " ")


def stored(page):
    """Everything this site has left in the browser."""
    return page.evaluate(
        """async () => ({ cookies: document.cookie, local: Object.keys(localStorage), session: Object.keys(sessionStorage),
        databases: (await indexedDB.databases()).map((d) => d.name), caches: await caches.keys(),
        workers: (await navigator.serviceWorker.getRegistrations()).length })"""
    )


def check_privacy(browser, url):
    """Holds the privacy page to what the site does: one host, nothing stored, and files checked with the network off."""
    context = browser.new_context()
    hosts = set()
    context.on("request", lambda r: hosts.add(r.url.split("/")[2]) if r.url.startswith("http") else None)
    page = context.new_page()
    page.goto(url)
    page.wait_for_selector("#demo-result .finding", timeout=30000)
    page.locator("#proof-shift").scroll_into_view_if_needed()
    page.wait_for_selector("#proof-shift .finding", timeout=30000)
    page.goto(url + "privacy/")
    check("This site sets no cookies" in page.locator("main").inner_text(), "privacy page loads")
    page.goto(url + "app/", wait_until="networkidle")
    context.set_offline(True)
    page.set_input_files("#file", str(ROOT / "public" / "samples" / "churn-leaky.csv"))
    page.wait_for_function("document.querySelector('#status').textContent.startsWith('Checked churn-leaky.csv')", timeout=30000)
    check("4 problems" in counts(page), "a file is checked with the network off once the app has loaded")
    context.set_offline(False)
    check(hosts == {url.split("/")[2]}, f"no request to any other host ({sorted(hosts)})")
    left = stored(page)
    check(not any(left.values()) and not context.cookies(), f"no cookie and nothing in browser storage ({left})")
    context.close()


def check_landing(browser, url):
    """The landing page at the site's root. Returns the hero's large reading, to compare with the app's."""
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.goto(url)
    check("Datasheet Desk" in page.title(), "landing page loads")
    page.wait_for_selector("#demo-result .finding", timeout=30000)
    c = page.locator("#demo-status").inner_text()
    check("4 problems" in c and "9 warnings" in c, f"landing hero checks the leaky sample in the page ({c})")
    number = page.locator("#demo-result .readout .num").inner_text()
    title = page.locator("#demo-result .finding .title").inner_text()
    check(page.locator("#demo-result .readout .scale").count() == 1 and '"cancellation_date"' in title, f"landing hero shows the first finding's reading on its scale ({number}, {title})")
    check("Sample data: a synthetic customer churn file" in page.locator("#demo-note").inner_text(), "landing hero says its data is a synthetic sample")
    check("Your file stays in this tab" in page.locator("main").inner_text(), "landing page promises the file stays in the tab")
    first_row = (ROOT / "public" / "samples" / "churn-leaky.csv").read_text(encoding="utf-8").splitlines()[1].split(",")
    check(page.locator("#demo-grid tbody tr").first.locator("td").all_inner_texts() == first_row, "landing table shows the file's own first row")
    page.locator("#demo-grid button", has_text="country").focus()
    page.keyboard.press("Enter")
    check('"country" has the same value' in page.locator("#demo-result").inner_text(), "a marked column opens its finding from the keyboard")
    check(page.locator("[data-threshold]").first.inner_text() != "", "landing limits are filled from the thresholds")
    page.locator("#proof-shift").scroll_into_view_if_needed()
    page.wait_for_selector("#proof-shift .finding", timeout=30000)
    text = page.locator("#proof-shift").inner_text()
    check("A classifier can tell the test rows from the training rows" in text and '"signup_date" alone' in text, "landing proof runs the shifted split sample")
    check(page.locator("#proof-sheet").inner_text().startswith("# Datasheet: churn-leaky.csv"), "landing proof shows the leaky sample's datasheet")
    notices = page.request.get(url + "third-party-notices.txt")
    check(notices.ok and "SIL Open Font License" in notices.text(), "third-party notices are served")
    for width in (360, 768):
        page.set_viewport_size({"width": width, "height": 844})
        overflow = page.evaluate("document.documentElement.scrollWidth - window.innerWidth")
        check(overflow <= 0, f"landing page: no horizontal scroll at {width} px (overflow {overflow})")
    page.set_viewport_size({"width": 1440, "height": 900})
    page.evaluate("window.scrollTo(0, 0)")
    page.locator(".hero-side a", has_text="Check a file").click()
    page.wait_for_url("**/datasheet-desk/app/")
    check(page.get_by_role("button", name="Leaky sample").is_visible(), "the landing page's button opens the app")
    check(not errors, f"landing page: no page errors ({errors[:3]})")
    page.close()
    return number


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--large-mb", type=float, default=50)
    args = ap.parse_args()
    if not (ROOT / "dist" / "index.html").exists():
        sys.exit("dist/ is missing: run npm run build first")
    with tempfile.TemporaryDirectory() as tmp:
        server, url = serve(tmp)
        large = pathlib.Path(tmp) / "large-leaky.csv"
        if args.large_mb > 0:
            subprocess.run(["node", str(ROOT / "scripts" / "make-large.ts"), str(large), str(args.large_mb)], check=True)
        with sync_playwright() as p:
            exe = os.environ.get("CHROMIUM_PATH")
            browser = p.chromium.launch(executable_path=exe) if exe else p.chromium.launch()
            page = browser.new_page(viewport={"width": 1440, "height": 900}, accept_downloads=True)
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            hero_number = check_landing(browser, url)
            check_privacy(browser, url)

            page.goto(url + "app/")
            check("Datasheet Desk" in page.title(), "page loads")

            page.get_by_role("button", name="Leaky sample").click()
            page.wait_for_selector(".counts", timeout=30000)
            c = counts(page)
            check("4 problems" in c, f"leaky sample shows 4 problems ({c})")
            text = page.locator("#sections").inner_text()
            for needle in ['"cancellation_date" alone predicts the target', '"churn_status" looks like a rewording', "15 rows are exact copies", "11 rows nearly repeat"]:
                check(needle in text, f"leaky sample finding: {needle}")
            check(page.locator("#target").input_value() == "11", "target guessed as the last column (churned)")
            scores = page.locator("details.scores").text_content()
            check("Probe AUC (5-fold)" in scores, "score table has the probe AUC column")
            cell = probe_cell(page, "cancellation_date")
            check(cell == "0.99", f"score table shows the out-of-fold probe AUC of the leaking column ({cell})")
            first = page.locator("#sections .finding .readout .num").first.inner_text()
            check(first == hero_number, f"the landing hero's reading is the app's first reading ({hero_number} and {first})")

            with page.expect_download() as dl:
                page.get_by_role("button", name="Save datasheet (.md)").click()
            md = pathlib.Path(dl.value.path()).read_text(encoding="utf-8")
            check(dl.value.suggested_filename == "churn-leaky.datasheet.md", "datasheet file name")
            check(md.startswith("# Datasheet: churn-leaky.csv") and "## What was not checked" in md, "datasheet content")

            page.select_option("#target", label="monthly_spend")
            page.wait_for_function("document.querySelector('#status').textContent.startsWith('Checked')")
            scores = page.locator("details.scores").text_content()
            check("Probe R² (5-fold)" in scores, "a numeric target gets the linear probe's out-of-fold R squared column")
            cell = probe_cell(page, "plan")
            check(cell == "0.94", f"the R squared cell of the column that sets the price is filled ({cell})")

            page.get_by_role("button", name="Copy Markdown").click()
            page.wait_for_function("document.querySelector('#copied').textContent !== ''")
            page.select_option("#target", label="(none)")
            page.wait_for_function("document.querySelector('#status').textContent.startsWith('Checked')")
            copied = page.locator("#copied").inner_text()
            check(copied == "", f"the copy message is cleared when the target changes the datasheet ({copied!r})")
            check("Label leakage, rewording" in page.locator("#sections").inner_text(), "no target: the skipped checks are listed")

            page.get_by_role("button", name="Copy Markdown").click()
            page.wait_for_function("document.querySelector('#copied').textContent !== ''")
            hidden = page.evaluate("document.querySelector('[data-sample=\"churn-clean.csv\"]').click(), document.getElementById('results').hidden")
            check(hidden, "old results are hidden as soon as another file starts loading")
            page.wait_for_function("document.querySelector('#status').textContent.includes('churn-clean.csv')")
            page.wait_for_function("document.querySelector('#status').textContent.startsWith('Checked')")
            c = counts(page)
            check("0 problems" in c and "0 warnings" in c, f"clean sample has no problems or warnings ({c})")
            copied = page.locator("#copied").inner_text()
            check(copied == "", f"the previous file's copy message is cleared for the next file ({copied!r})")

            page.get_by_role("button", name="Shifted split sample").click()
            page.wait_for_function("document.querySelector('#status').textContent.startsWith('Checked churn-shifted.csv')")
            c = counts(page)
            check(c.startswith("0 problems 1 warning 2 notes"), f"shifted split sample has 0 problems and 1 warning ({c})")
            text = page.locator("#sections").text_content()
            check("A classifier can tell the test rows from the training rows (AUC 1.00)" in text, "shifted split sample: adversarial validation warns")
            check('"signup_date" alone: out-of-fold AUC 1.00' in text and '"monthly_spend" alone: out-of-fold AUC 0.72' in text, "shifted split sample: the drifting columns are named")

            page.evaluate(
                """async () => { const text = await (await fetch('../samples/churn-leaky.csv')).text();
                const dt = new DataTransfer(); dt.items.add(new File([text], 'dropped.csv', { type: 'text/csv' }));
                document.querySelector('footer').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); }"""
            )
            page.wait_for_function("document.querySelector('#status').textContent.startsWith('Checked dropped.csv')")
            check("4 problems" in counts(page), "a file dropped outside the drop zone is checked")

            # A file with its own split, where the test rows' "x" is shifted: adversarial validation must warn and name "x".
            page.evaluate(
                """() => { const lines = ['x,z,y,split']; let s = 7;
                const r = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
                for (let i = 0; i < 600; i++) { const t = i % 4 === 0;
                  lines.push([(r() * 3 + (t ? 2 : 0)).toFixed(3), r().toFixed(3), r() < 0.5 ? 1 : 0, t ? 'test' : 'train'].join(',')); }
                const dt = new DataTransfer(); dt.items.add(new File([lines.join('\\n')], 'shifted.csv', { type: 'text/csv' }));
                document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); }"""
            )
            page.wait_for_function("document.querySelector('#status').textContent.startsWith('Checked shifted.csv')")
            text = page.locator("#sections").text_content()
            check("A classifier can tell the test rows from the training rows" in text and '"x" alone: out-of-fold AUC' in text, "adversarial validation warns about a shifted split and names the column")

            page.evaluate(
                """() => { const bytes = new Uint8Array(200); bytes.set([0x50, 0x4b, 0x03, 0x04]);
                const dt = new DataTransfer(); dt.items.add(new File([bytes], 'book.xlsx'));
                document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); }"""
            )
            page.wait_for_function("document.querySelector('#status').textContent.startsWith('Could not check')")
            status = page.locator("#status").inner_text()
            check("Excel workbook (.xlsx)" in status and page.locator("#results").is_hidden(), f"an Excel workbook is refused with a message ({status})")

            page.set_viewport_size({"width": 390, "height": 844})
            overflow = page.evaluate("document.documentElement.scrollWidth - window.innerWidth")
            check(overflow <= 0, f"no horizontal scroll at 390 px (overflow {overflow})")

            long_name = "a" * 150 + ".csv"
            page.evaluate(
                """async (name) => { const text = await (await fetch('../samples/churn-clean.csv')).text();
                const dt = new DataTransfer(); dt.items.add(new File([text], name, { type: 'text/csv' }));
                document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); }""",
                long_name,
            )
            page.wait_for_function(f"document.querySelector('#status').textContent.startsWith('Checked {long_name}')")
            overflow = page.evaluate("document.documentElement.scrollWidth - window.innerWidth")
            check(overflow <= 0, f"a 150-letter file name wraps at 390 px (overflow {overflow})")

            if args.large_mb > 0:
                page.set_viewport_size({"width": 1440, "height": 900})
                size = large.stat().st_size
                page.evaluate(
                    """() => { window.__gaps = []; let last = performance.now();
                    const tick = (t) => { window.__gaps.push(t - last); last = t; if (!window.__stop) requestAnimationFrame(tick); };
                    requestAnimationFrame(tick); }"""
                )
                page.set_input_files("#file", str(large))
                page.wait_for_function(
                    "document.querySelector('#status').textContent.startsWith('Checked large-leaky.csv')", timeout=600000
                )
                page.evaluate("window.__stop = true")
                gaps = page.evaluate("window.__gaps")
                summary = page.locator("#summary").inner_text()
                worst = max(gaps)
                print(f"     large file: {size / 1048576:.1f} MB, {len(gaps)} frames, longest frame gap {worst:.0f} ms")
                print(f"     {summary.splitlines()[-1][:200]}")
                check(size >= args.large_mb * 1024 * 1024, f"large file is at least {args.large_mb} MB")
                check(worst < MAX_FRAME_GAP_MS, f"main thread never blocked {MAX_FRAME_GAP_MS} ms or more during the large file (worst {worst:.0f} ms)")
                check('"cancellation_date" alone predicts the target' in page.locator("#sections").inner_text(), "large file: leakage found")

            check(not errors, f"no page errors ({errors[:3]})")
            browser.close()
        server.shutdown()
    if failures:
        sys.exit(f"{len(failures)} browser checks failed")
    print("all browser checks passed")


if __name__ == "__main__":
    main()
