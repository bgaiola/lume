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
        let log = find(.button,"Chat de la sesión",prefix:true)
        XCTAssertTrue(log.waitForExistence(timeout: 10),"Technician chat missing from the session")
        let field = tab.textFields.firstMatch
        let longField = tab.textViews.firstMatch
        if !field.exists && !longField.exists {
            for _ in 0..<4 where !log.isHittable { tab.swipeUp() }
            log.tap()
        }
        let entry = longField.exists ? longField : field
        XCTAssertTrue(entry.waitForExistence(timeout: 8),"Missing message field")
        entry.tap()
        entry.typeText("Hola desde Safari QA")
        let send = find(.button,"Enviar")
        XCTAssertTrue(send.waitForExistence(timeout: 8),"Missing send button")
        send.tap()
        let reply = find(.any,"Recibido en el Mac QA")
        XCTAssertTrue(reply.waitForExistence(timeout: 32),"No reply arrived from the Mac")
        let ask = find(.button,"Solicitar control")
        for _ in 0..<4 where !ask.isHittable { tab.swipeDown() }
        XCTAssertTrue(ask.waitForExistence(timeout: 8),"No screen control request")
        ask.tap()
        let stop = find(.button,"Terminar control")
        XCTAssertTrue(stop.waitForExistence(timeout: 25),"Customer approval did not appear")
        for _ in 0..<4 where !enter.isHittable { tab.swipeDown() }
        enter.tap()
        XCTAssertTrue(exit.waitForExistence(timeout: 8))
        let video = find(.any,"Pantalla compartida")
        if video.exists && video.isHittable {
            video.coordinate(withNormalizedOffset:CGVector(dx:0.5,dy:0.5)).tap()
        } else {
            // The centre of the full viewport is inside the 16:9 picture even on a tall iPhone.
            tab.coordinate(withNormalizedOffset:CGVector(dx:0.5,dy:0.52)).tap()
        }
        let tools = find(.button,"Herramientas y chat")
        tools.tap()
        let keyboard = find(.button,"Teclado")
        XCTAssertTrue(keyboard.waitForExistence(timeout: 8),"Missing touch keyboard button")
        keyboard.tap()
        let remoteKey = find(.textView,"Teclado remoto")
        XCTAssertTrue(remoteKey.waitForExistence(timeout: 10),"Missing remote keyboard field")
        remoteKey.typeText("ñ")
        print("PASS Mobile Safari exchanged chat with the Mac and entered and left fullscreen by touch.")
    }
}
