import XCTest

final class PhoneFlow: XCTestCase {
    func testSessionInMobileSafari() throws {
        continueAfterFailure = false
        let browser = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        browser.activate()
        let tab = browser.webViews.firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 25), "The Safari session did not open")
        func find(_ type: XCUIElement.ElementType, _ expected: String, prefix: Bool = false) -> XCUIElement {
            let comparison = prefix ? "BEGINSWITH[c]" : "==[c]"
            let pred = NSPredicate(format:"label \(comparison) %@ OR identifier \(comparison) %@",expected,expected)
            return tab.descendants(matching:type).matching(pred).firstMatch
        }
        let enter = find(.button,"Pantalla completa")
        XCTAssertTrue(enter.waitForExistence(timeout: 40),"Missing full screen action")
        enter.tap()
        let exit = find(.button,"Salir de pantalla completa")
        XCTAssertTrue(exit.waitForExistence(timeout: 8),"One tap must enter fullscreen on iPhone")
        sleep(1)
        exit.tap()
        XCTAssertTrue(enter.waitForExistence(timeout: 8),"One tap must return to the panel")
        let log = find(.any,"Chat de la sesión",prefix:true)
        XCTAssertTrue(log.waitForExistence(timeout: 10),"Technician chat missing from the session")
        let field = tab.textFields.firstMatch
        let longField = tab.textViews.firstMatch
        if !field.exists && !longField.exists { log.tap() }
        let entry = longField.exists ? longField : field
        XCTAssertTrue(entry.waitForExistence(timeout: 8),"Missing message field")
        entry.tap()
        entry.typeText("Hola desde Safari QA")
        let send = find(.button,"Enviar")
        XCTAssertTrue(send.waitForExistence(timeout: 8),"Missing send button")
        send.tap()
        let reply = find(.any,"Recibido en el Mac QA")
        XCTAssertTrue(reply.waitForExistence(timeout: 32),"No reply arrived from the Mac")
        print("PASS Mobile Safari exchanged chat with the Mac and entered and left fullscreen by touch.")
    }
}
