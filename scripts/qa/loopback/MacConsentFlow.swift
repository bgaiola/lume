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
        let stop = app.buttons.matching(NSPredicate(format:"label CONTAINS[c] %@ OR title CONTAINS[c] %@", "Finalizar compartición", "Finalizar compartición")).firstMatch
        let sharing = app.staticTexts.matching(NSPredicate(format:"label CONTAINS[c] %@ OR value CONTAINS[c] %@", "Pantalla compartida", "Pantalla compartida")).firstMatch
        let deadline = Date().addingTimeInterval(25)
        while Date() < deadline && !(stop.exists || sharing.exists || FileManager.default.fileExists(atPath: marker("connected").path)) {
            Thread.sleep(forTimeInterval: 0.25)
        }
        XCTAssertTrue(stop.exists || sharing.exists || FileManager.default.fileExists(atPath: marker("connected").path), "The QA customer app did not start sharing. " + String(app.debugDescription.prefix(4000)))
        try show("selected")
        waitForFile("red-seen", seconds: 50)
        try show("alternate")
        waitForFile("blue-seen", seconds: 40)
        Thread.sleep(forTimeInterval: 16)
        try show("selected")
        waitForFile("red-returned", seconds: 40)
        app.terminate()
    }
}
