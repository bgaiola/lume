import XCTest
import AppKit

final class MacConsentFlow: XCTestCase {
    private let qaIdentifier = "es.lume.qa.loopback"
    private let work = URL(fileURLWithPath: "/tmp/lume-monitor-qa", isDirectory: true)

    private func marker(_ name: String) -> URL { work.appendingPathComponent(name) }
    private func waitForFile(_ name: String, seconds: Int) {
        let deadline = Date().addingTimeInterval(TimeInterval(seconds))
        while Date() < deadline {
            if FileManager.default.fileExists(atPath: marker(name).path) { return }
            Thread.sleep(forTimeInterval: 0.25)
        }
        XCTFail("The loopback technician did not report " + name)
    }
    private func show(_ name: String) throws {
        try Data().write(to: marker(name + ".active"), options: .atomic)
    }
    func testWholeDisplayThroughTheCustomerApp() throws {
        continueAfterFailure = false
        XCTAssertEqual(try String(contentsOf: marker("isolated-ci"), encoding: .utf8), "ephemeral-mac-loopback")
        XCTAssertTrue(FileManager.default.fileExists(atPath: "/Applications/LumeQA.app/Contents/Info.plist"))
        XCTAssertEqual(Bundle(url: URL(fileURLWithPath: "/Applications/LumeQA.app"))?.bundleIdentifier, qaIdentifier)
        waitForFile("ready", seconds: 90)
        let app = XCUIApplication(bundleIdentifier: qaIdentifier)
        app.launch()
        let input = app.textFields.firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 20), "Installed test app must render the customer code field")
        input.click()
        input.typeText("Q7T2K")
        let enter = app.buttons["Entrar"].firstMatch
        XCTAssertTrue(enter.exists)
        enter.click()
        let picker = app.popUpButtons.firstMatch
        if !picker.waitForExistence(timeout: 20) {
            XCTFail("The test app did not load the customer's display picker. Visible test UI: " + String(app.debugDescription.prefix(5000)))
            return
        }
        picker.click()
        let screen = app.descendants(matching: .menuItem).matching(NSPredicate(format: "title BEGINSWITH[c] %@ OR label BEGINSWITH[c] %@", "Pantalla completa", "Pantalla completa")).firstMatch
        if !screen.waitForExistence(timeout: 4) {
            XCTFail("The test display was not offered through the native accessibility picker. " + String(app.debugDescription.prefix(5000)))
            return
        }
        screen.click()
        let share = app.buttons["Compartir pantalla"].firstMatch
        XCTAssertTrue(share.waitForExistence(timeout: 5) && share.isEnabled)
        share.click()
        Thread.sleep(forTimeInterval: 2)
        print("Screen Recording requested through the installed fixture app.")
        let settings = XCUIApplication(bundleIdentifier: "com.apple.systempreferences")
        let url = try XCTUnwrap(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"))
        XCTAssertTrue(NSWorkspace.shared.open(url))
        Thread.sleep(forTimeInterval: 4)
        settings.activate()
        let window = settings.windows.firstMatch
        XCTAssertTrue(window.waitForExistence(timeout: 8))
        print("Privacy pane before adding an app: " + String(settings.debugDescription.prefix(26000)))
        // Only open the app chooser on the disposable Mac. Security dialogs and
        // protected fields belong to the account owner and are never handled.
        let addItems = settings.buttons.matching(NSPredicate(format: "label ==[c] %@ OR title ==[c] %@ OR identifier ==[c] %@ OR label BEGINSWITH[c] %@", "Add", "Add", "Add", "Add application"))
        let recordingSwitch = settings.switches["LumeQA_Toggle"]
        XCTAssertTrue(recordingSwitch.exists)
        let addButtonsBelowScreenRow = addItems.allElementsBoundByIndex.filter { $0.frame.minY > recordingSwitch.frame.maxY }
        guard let add = addButtonsBelowScreenRow.min(by: { $0.frame.minY < $1.frame.minY }) else { print("No Add button below the screen row"); return }
        guard add.isEnabled else { print("Add button is locked"); return }
        add.click()
        Thread.sleep(forTimeInterval: 2)
        print("Visible settings after the Add button: " + String(settings.debugDescription.prefix(18000)))
        let front = NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "unavailable"
        print("macOS frontmost after Add: " + front)
        let authOwners = NSWorkspace.shared.runningApplications.compactMap(\.bundleIdentifier).filter {
            $0.hasPrefix("com.apple.") && ["SecurityAgent", "LocalAuthentication", "Authorization", "CoreServicesUIAgent"].contains(where: $0.localizedCaseInsensitiveContains)
        }
        for owner in Set(authOwners + [front, "com.apple.systempreferences"]).sorted() where owner.hasPrefix("com.apple.") {
            let ui = XCUIApplication(bundleIdentifier: owner)
            guard ui.exists else { continue }
            print("Apple permission dialog " + owner + " windows=" + String(ui.windows.count) + " protected-password-fields=" + String(ui.secureTextFields.count) + " panels=" + String(ui.sheets.count))
        }
    }
}
