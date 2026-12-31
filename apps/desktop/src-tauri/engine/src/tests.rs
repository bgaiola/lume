//! The promises of the engine, on a pretend computer.
use crate::{desktop::*, fake::*, Button, Engine, ManualInput, Modifier};
use std::{
    sync::{atomic::Ordering, mpsc::channel, Arc},
    thread,
    time::{Duration, Instant},
};

const SESSION: &str = "11111111-1111-1111-1111-111111111111";
const GRANT: &str = "22222222-2222-2222-2222-222222222222";
const OTHER: &str = "33333333-3333-3333-3333-333333333333";

fn computer() -> (Arc<Fake>, Engine) {
    let fake = Arc::new(Fake::default());
    (fake.clone(), Engine::with(Arc::new(Handle(fake))))
}

struct Answer {
    kind: u8,
    number: u32,
    pointer: (f32, f32),
    generation: u32,
    jpeg: Vec<u8>,
}
fn frame(engine: &Engine, after: u32) -> Result<Answer, String> {
    let bytes = engine.share_frame(SESSION, after)?;
    let word = |at: usize| <[u8; 4]>::try_from(&bytes[at..at + 4]).unwrap();
    Ok(Answer {
        kind: bytes[0],
        number: u32::from_le_bytes(word(1)),
        pointer: (f32::from_le_bytes(word(5)), f32::from_le_bytes(word(9))),
        generation: u32::from_le_bytes(word(13)),
        jpeg: bytes[17..].into(),
    })
}
/// Asks the way the interface does until the answer is of that kind.
fn until(engine: &Engine, kind: u8, mut after: u32) -> Answer {
    for _ in 0..40 {
        let answer = frame(engine, after).expect("still sharing");
        if answer.kind == kind {
            return answer;
        }
        after = answer.number;
    }
    panic!("no answer of kind {kind}");
}
/// The engine with the left monitor on screen and control granted, and the generation to aim with.
fn controlled() -> (Arc<Fake>, Engine, u32) {
    let (fake, engine) = computer();
    engine.begin_display_share(true, SESSION, LEFT).unwrap();
    let generation = until(&engine, 1, 0).generation;
    engine.grant_control(true, SESSION, GRANT).unwrap();
    (fake, engine, generation)
}
fn soon(what: &str, mut happens: impl FnMut() -> bool) {
    let limit = Instant::now() + Duration::from_secs(3);
    while !happens() {
        assert!(Instant::now() < limit, "{what}");
        thread::sleep(Duration::from_millis(5));
    }
}

const MIDDLE: (f64, f64) = (0.5, 0.5);
fn click() -> ManualInput {
    let (x, y) = MIDDLE;
    let button = Button::Left;
    ManualInput::Click { x, y, button }
}
fn down() -> ManualInput {
    let (x, y) = MIDDLE;
    ManualInput::Down {
        x,
        y,
        button: Button::Left,
        modifiers: vec![Modifier::Shift],
    }
}
fn up() -> ManualInput {
    let (x, y) = MIDDLE;
    let button = Button::Left;
    ManualInput::Up { x, y, button }
}

#[test]
fn nothing_begins_without_a_click_in_the_window() {
    let (_, engine) = computer();
    let refused = Err("Local approval required".into());
    assert_eq!(engine.begin_display_share(false, SESSION, LEFT), refused);
    assert_eq!(engine.begin_share(false, SESSION, WINDOW), refused);
    engine.begin_display_share(true, SESSION, LEFT).unwrap();
    assert_eq!(engine.grant_control(false, SESSION, GRANT), refused);
    assert_eq!(engine.grant_clipboard(false, SESSION, GRANT), refused);
    assert_eq!(
        engine.manual_input(SESSION, GRANT, 1, &click()),
        Err("Permission ended".into())
    );
    assert_eq!(
        engine.clipboard_read(SESSION, GRANT),
        Err("Permission ended".into())
    );
    assert_eq!(
        engine.clipboard_write(SESSION, GRANT, "x".into()),
        Err("Permission ended".into())
    );
}

#[test]
fn a_monitor_already_shown_comes_back_with_lume_behind() {
    let (_, engine, _) = controlled();
    let refused = Err("Local approval required".into());
    assert_eq!(engine.switch_display(false, SESSION, RIGHT), refused);
    engine.switch_display(true, SESSION, RIGHT).unwrap();
    // Whoever controls has clicked on another window since then.
    for display in [LEFT, RIGHT] {
        assert_eq!(engine.switch_display(false, SESSION, display), Ok(()));
    }
    // What was shown in one share says nothing about the next.
    engine.begin_display_share(true, SESSION, LEFT).unwrap();
    assert_eq!(engine.switch_display(false, SESSION, RIGHT), refused);
}

#[test]
fn lists_what_can_be_shared_with_names_people_understand() {
    let (_, engine) = computer();
    let displays = engine.share_displays().unwrap();
    let titles: Vec<_> = displays.iter().map(|d| d.title.as_str()).collect();
    assert_eq!(titles, ["Monitor 1 · Dell U2720Q", "Monitor 2"]);
    assert_eq!((displays[1].width, displays[1].height), (100, 50));
    assert!(displays[0].primary && !displays[1].primary);
    assert_eq!(engine.share_windows().unwrap()[0].title, "Notas");
    let missing = Err("Monitor disconnected".into());
    assert_eq!(engine.begin_display_share(true, SESSION, 99), missing);
    assert_eq!(
        engine.begin_share(true, SESSION, 99),
        Err("Window closed".into())
    );
}

#[test]
fn a_reader_gets_each_change_once_and_waits_for_the_next() {
    let (fake, engine) = computer();
    engine.begin_display_share(true, SESSION, LEFT).unwrap();
    let first = until(&engine, 1, 0);
    assert_eq!(first.jpeg[..2], [0xff, 0xd8]);
    assert_eq!(first.pointer, (-1.0, -1.0));

    let began = Instant::now();
    let same = frame(&engine, first.number).unwrap();
    assert_eq!((same.kind, same.number), (2, first.number));
    assert!(same.jpeg.is_empty());
    assert!(began.elapsed() >= Duration::from_millis(240));

    fake.world.lock().unwrap().pointer = Some((63, 0));
    let moved = frame(&engine, first.number).unwrap();
    assert_eq!((moved.kind, moved.pointer), (2, (1.0, 0.0)));
    assert!(moved.number > first.number);
    fake.world.lock().unwrap().pointer = Some((64, 0));
    assert_eq!(frame(&engine, moved.number).unwrap().pointer, (-1.0, -1.0));

    fake.world.lock().unwrap().colour = 200;
    let second = until(&engine, 1, moved.number);
    assert_ne!(second.jpeg, first.jpeg);
    // Whoever starts over receives the last picture again.
    assert_eq!(until(&engine, 1, 0).jpeg, second.jpeg);
}

#[test]
fn capture_never_runs_ahead_of_the_reader() {
    let (fake, engine) = computer();
    engine.begin_display_share(true, SESSION, LEFT).unwrap();
    let grabs = || fake.world.lock().unwrap().grabs;
    let repaint = |colour| fake.world.lock().unwrap().colour = colour;
    soon("the first picture", || grabs() == 1);
    for colour in 1..8 {
        repaint(colour);
        thread::sleep(Duration::from_millis(40));
    }
    assert_eq!(grabs(), 1);
    let first = until(&engine, 1, 0);
    // Once it is taken, the next one is ready before anybody asks.
    soon("the next picture", || grabs() == 2);
    thread::sleep(Duration::from_millis(80));
    assert_eq!(grabs(), 2);
    let began = Instant::now();
    assert_eq!(frame(&engine, first.number).unwrap().kind, 1);
    assert!(began.elapsed() < Duration::from_millis(30));
}

#[test]
fn a_driver_that_paints_in_silence_is_noticed() {
    let (fake, engine) = computer();
    fake.world.lock().unwrap().silent = true;
    engine.begin_display_share(true, SESSION, LEFT).unwrap();
    let mut last = until(&engine, 1, 0).number;
    fake.world.lock().unwrap().colour = 90;
    last = until(&engine, 1, last).number;
    // Once is enough to stop waiting for the driver to say it.
    let asked = Instant::now();
    for colour in 91..101 {
        fake.world.lock().unwrap().colour = colour;
        last = until(&engine, 1, last).number;
    }
    assert!(asked.elapsed() < Duration::from_millis(1_500));
}

#[test]
fn a_system_that_cannot_tell_is_not_asked_all_the_time() {
    let (fake, engine) = computer();
    fake.world.lock().unwrap().unsure = true;
    engine.begin_display_share(true, SESSION, LEFT).unwrap();
    let first = until(&engine, 1, 0).number;
    let grabs = || fake.world.lock().unwrap().grabs;
    // A computer that is busy takes longer to be sure, and sleeps for longer.
    soon("enough equal pictures", || grabs() > 20);
    let (began, before) = (Instant::now(), grabs());
    thread::sleep(Duration::from_millis(1_000));
    let after = grabs() - before;
    let most = began.elapsed().as_millis() as usize / 120 + 1;
    assert!((3..=most).contains(&after), "{after}, {most}");
    let changed = Instant::now();
    fake.world.lock().unwrap().colour = 90;
    until(&engine, 1, first);
    assert!(changed.elapsed() < Duration::from_secs(1));
}

#[test]
fn a_pause_hides_everything_and_ends_with_a_new_picture() {
    let (fake, engine, generation) = controlled();
    let before = until(&engine, 1, 0);
    fake.world.lock().unwrap().sight = Some(Sight::Secure);
    let secure = until(&engine, 3, before.number);
    assert_eq!(frame(&engine, secure.number).unwrap().kind, 3);
    engine
        .manual_input(SESSION, GRANT, generation, &click())
        .unwrap();
    assert!(fake.log().is_empty());

    fake.world.lock().unwrap().sight = Some(Sight::Covered);
    let covered = until(&engine, 0, secure.number);
    fake.world.lock().unwrap().sight = None;
    let after = until(&engine, 1, covered.number);
    assert_eq!(after.jpeg, before.jpeg);
    // The permission survives, but not what was aimed at the picture before.
    engine
        .manual_input(SESSION, GRANT, generation, &click())
        .unwrap();
    assert!(fake.log().is_empty());
    engine
        .manual_input(SESSION, GRANT, after.generation, &click())
        .unwrap();
    assert_eq!(fake.log(), ["(32, 20)", "+Left", "-Left"]);
}

#[test]
fn an_action_aimed_at_one_monitor_never_lands_on_another() {
    let (fake, engine, left) = controlled();
    let act = |generation| engine.manual_input(SESSION, GRANT, generation, &click());
    act(left).unwrap();
    assert_eq!(fake.log(), ["(32, 20)", "+Left", "-Left"]);

    engine.switch_display(true, SESSION, RIGHT).unwrap();
    act(left).unwrap();
    let right = until(&engine, 1, 0).generation;
    assert_ne!(left, right);
    act(left).unwrap();
    assert!(fake.log().is_empty());
    act(right).unwrap();
    assert_eq!(fake.log(), ["(114, 25)", "+Left", "-Left"]);

    // Back to the first one: what was aimed at it before is still old.
    engine.switch_display(true, SESSION, LEFT).unwrap();
    until(&engine, 1, 0);
    act(left).unwrap();
    act(right).unwrap();
    assert!(fake.log().is_empty());
}

#[test]
fn a_shared_window_does_not_give_the_system_away() {
    let (fake, engine) = computer();
    // Taken by every system.
    let leave = ManualInput::Press {
        key: "Tab".into(),
        modifiers: vec![Modifier::Alt, Modifier::Meta],
    };
    let tab = ManualInput::Key { key: "Tab".into() };
    let mut held = down();
    if let ManualInput::Down { modifiers, .. } = &mut held {
        *modifiers = vec![Modifier::Control, Modifier::Alt];
    }
    for (whole_monitor, expected) in [(false, 0), (true, 1)] {
        if whole_monitor {
            engine.begin_display_share(true, SESSION, LEFT).unwrap();
        } else {
            engine.begin_share(true, SESSION, WINDOW).unwrap();
        }
        let generation = until(&engine, 1, 0).generation;
        engine.grant_control(true, SESSION, GRANT).unwrap();
        let act = |action| engine.manual_input(SESSION, GRANT, generation, action);
        assert_eq!(act(&leave), Ok(()));
        let tabs = |log: Vec<String>| log.iter().filter(|l| l.contains("+Named(\"Tab")).count();
        assert_eq!(tabs(fake.log()), expected);
        assert_eq!(act(&tab), Ok(()));
        assert_eq!(tabs(fake.log()), 1);
        if cfg!(not(target_os = "macos")) {
            assert_eq!(act(&held), Ok(()));
            assert_eq!(fake.log().is_empty(), !whole_monitor);
        }
    }
}

#[test]
fn an_action_on_its_way_when_the_monitor_changes_is_dropped() {
    let (fake, engine, left) = controlled();
    let ((asked, was_asked), (answer, answers)) = (channel(), channel());
    *fake.slow.lock().unwrap() = Some((asked, answers));
    thread::scope(|scope| {
        let action = scope.spawn(|| engine.manual_input(SESSION, GRANT, left, &click()));
        was_asked.recv().unwrap();
        engine.switch_display(true, SESSION, RIGHT).unwrap();
        until(&engine, 1, 0);
        answer.send(()).unwrap();
        assert_eq!(action.join().unwrap(), Ok(()));
    });
    assert!(fake.log().is_empty());
}

#[test]
fn changing_the_monitor_lets_go_and_only_a_monitor_can_be_changed() {
    let (fake, engine, left) = controlled();
    engine.manual_input(SESSION, GRANT, left, &down()).unwrap();
    fake.log();
    assert_eq!(
        engine.switch_display(true, SESSION, 99),
        Err("Monitor disconnected".into())
    );
    assert!(fake.log().is_empty());
    engine.switch_display(true, SESSION, RIGHT).unwrap();
    assert_eq!(fake.log(), ["-Left", "-Shift"]);
    assert_eq!(engine.shared_area().map(|area| area.x), Some(64));

    engine.begin_share(true, OTHER, WINDOW).unwrap();
    assert!(engine.switch_display(true, OTHER, LEFT).is_err());
    assert_eq!(
        engine.switch_display(true, SESSION, LEFT),
        Err("Session ended".into())
    );
}

#[test]
fn another_size_is_another_target() {
    let (fake, engine, old) = controlled();
    let before = until(&engine, 1, 0);
    let resize = |width| {
        fake.world.lock().unwrap().monitors[0].bounds.width = width;
    };
    resize(80);
    fake.world.lock().unwrap().colour = 9;
    let after = until(&engine, 1, before.number);
    assert_ne!(after.generation, old);
    engine.manual_input(SESSION, GRANT, old, &click()).unwrap();
    assert!(fake.log().is_empty());
    // It changed again and there is no picture of it yet.
    resize(90);
    engine
        .manual_input(SESSION, GRANT, after.generation, &click())
        .unwrap();
    assert!(fake.log().is_empty());
}

#[test]
fn stopping_does_not_wait_for_a_slow_program() {
    let (fake, engine, generation) = controlled();
    let act = |event| engine.manual_input(SESSION, GRANT, generation, &event);
    act(down()).unwrap();
    fake.log();
    let ((asked, was_asked), (answer, answers)) = (channel(), channel());
    *fake.slow.lock().unwrap() = Some((asked, answers));
    thread::scope(|scope| {
        let action = scope.spawn(|| act(click()));
        was_asked.recv().unwrap();
        let began = Instant::now();
        engine.revoke_control(SESSION);
        assert!(began.elapsed() < Duration::from_millis(50));
        assert_eq!(fake.log(), ["-Left", "-Shift"]);
        answer.send(()).unwrap();
        assert_eq!(action.join().unwrap(), Err("Permission ended".into()));
    });
    assert!(fake.log().is_empty());
}

fn press(key: &str, modifiers: &[Modifier]) -> ManualInput {
    ManualInput::Press {
        key: key.into(),
        modifiers: modifiers.into(),
    }
}
fn write(text: &str) -> ManualInput {
    ManualInput::Text { text: text.into() }
}

#[test]
fn what_follows_a_change_of_window_never_reaches_lume() {
    let (fake, engine, generation) = controlled();
    let act = |event| {
        let done = engine.manual_input(SESSION, GRANT, generation, &event);
        assert_eq!(done, Ok(()));
    };
    let lume = Err("Lume in front".into());
    // A moment later, like every system does.
    let change_to = |front| {
        let mut world = fake.world.lock().unwrap();
        (world.front, world.next) = (NOTES, Some((front, Duration::from_millis(15))));
    };
    change_to(Target(8));
    act(press("Tab", &[Modifier::Alt]));
    act(press("Enter", &[]));
    assert_eq!(fake.log().len(), 6);
    for follows in [
        press("Enter", &[]),
        write("s\n"),
        press("a", &[Modifier::Control]),
        click(),
        down(),
    ] {
        for changes in [press("Tab", &[Modifier::Alt]), click(), write("\t")] {
            change_to(LUME);
            act(changes);
            assert!(!fake.log().is_empty());
            let told = engine.manual_input(SESSION, GRANT, generation, &follows);
            // Of a click on Lume nobody has to be told. It is there, in the picture.
            let clicks = matches!(follows, ManualInput::Click { .. });
            assert_eq!(
                told,
                if clicks { Ok(()) } else { lume.clone() },
                "{follows:?}"
            );
            assert_eq!(fake.log(), [""; 0]);
        }
    }
}

#[test]
fn allowing_gives_the_keyboard_back() {
    let (fake, engine) = computer();
    engine.begin_display_share(true, SESSION, LEFT).unwrap();
    let front = || fake.world.lock().unwrap().front;
    let allow = || fake.world.lock().unwrap().front = LUME;
    // There is nobody to give it to yet.
    allow();
    engine.grant_clipboard(true, SESSION, OTHER).unwrap();
    assert_eq!(front(), LUME);
    engine.grant_control(true, SESSION, GRANT).unwrap();
    assert_eq!(front(), NOTES);
    allow();
    engine.grant_clipboard(true, SESSION, OTHER).unwrap();
    assert_eq!(front(), NOTES);
    allow();
    engine.switch_display(true, SESSION, RIGHT).unwrap();
    assert_eq!(front(), NOTES);
    // Nobody is asked about a monitor that was already shown. The customer may be writing in the chat.
    allow();
    engine.switch_display(true, SESSION, LEFT).unwrap();
    assert_eq!(front(), LUME);
    // What was not allowed changes nothing.
    assert!(engine.grant_control(false, SESSION, GRANT).is_err());
    assert!(engine.grant_clipboard(false, SESSION, OTHER).is_err());
    assert_eq!(front(), LUME);
}

#[test]
fn what_receives_an_action_is_asked_again_just_before() {
    let (fake, engine, generation) = controlled();
    for event in [press("Enter", &[]), write("s\n"), down(), click()] {
        let ((asked, was_asked), (answer, answers)) = (channel(), channel());
        *fake.slow.lock().unwrap() = Some((asked, answers));
        thread::scope(|scope| {
            let act = || engine.manual_input(SESSION, GRANT, generation, &event);
            let action = scope.spawn(act);
            was_asked.recv().unwrap();
            fake.world.lock().unwrap().front = LUME;
            answer.send(()).unwrap();
            assert_eq!(action.join().unwrap(), Ok(()));
        });
        assert!(fake.log().is_empty(), "{event:?}");
        fake.world.lock().unwrap().front = NOTES;
    }
}

#[test]
fn neither_typing_nor_moving_wait_for_anything() {
    let (_, engine, generation) = controlled();
    let act = |event| {
        engine
            .manual_input(SESSION, GRANT, generation, &event)
            .unwrap();
    };
    let began = Instant::now();
    for letter in "bastante texto escrito deprisa".chars() {
        let key = letter.into();
        act(ManualInput::Key { key });
    }
    act(down());
    for _ in 0..30 {
        act(ManualInput::Move { x: 0.5, y: 0.5 });
    }
    act(up());
    assert!(began.elapsed() < Duration::from_millis(25));
}

#[test]
fn an_old_permission_does_not_come_back_with_a_new_one() {
    let (fake, engine, generation) = controlled();
    engine.revoke_control(SESSION);
    engine.grant_control(true, SESSION, OTHER).unwrap();
    assert_eq!(
        engine.manual_input(SESSION, GRANT, generation, &click()),
        Err("Permission ended".into())
    );
    assert!(fake.log().is_empty());
    engine
        .manual_input(SESSION, OTHER, generation, &click())
        .unwrap();
    assert_eq!(fake.log().len(), 3);
}

#[test]
fn letting_go_is_accepted_whatever_is_on_screen() {
    let (fake, engine, generation) = controlled();
    engine
        .manual_input(SESSION, GRANT, generation, &down())
        .unwrap();
    fake.log();
    engine
        .manual_input(SESSION, GRANT, generation + 7, &up())
        .unwrap();
    assert_eq!(fake.log(), ["(32, 20)", "-Left", "-Shift"]);
}

#[test]
fn a_combination_that_fails_half_way_leaves_nothing_pressed() {
    let (fake, engine, generation) = controlled();
    let press = ManualInput::Press {
        key: "!".into(),
        modifiers: vec![Modifier::Control, Modifier::Alt],
    };
    assert_eq!(
        engine.manual_input(SESSION, GRANT, generation, &press),
        Err("Keyboard unavailable".into())
    );
    assert_eq!(fake.log(), ["+Control", "+Alt", "-Control", "-Alt"]);
    engine.revoke_control(SESSION);
    assert!(fake.log().is_empty());
}

#[test]
fn what_the_secure_screen_did_not_let_go_is_let_go_afterwards() {
    let (fake, engine, generation) = controlled();
    engine
        .manual_input(SESSION, GRANT, generation, &down())
        .unwrap();
    fake.log();
    fake.locked.store(true, Ordering::SeqCst);
    fake.world.lock().unwrap().sight = Some(Sight::Secure);
    until(&engine, 3, 0);
    engine.end_share(SESSION);
    assert!(fake.log().is_empty());
    fake.locked.store(false, Ordering::SeqCst);
    soon("the button is let go", || {
        fake.world.lock().unwrap().log == ["-Left", "-Shift"]
    });
}

#[test]
fn a_share_ends_with_what_was_being_shown() {
    let (fake, engine, generation) = controlled();
    engine
        .manual_input(SESSION, GRANT, generation, &down())
        .unwrap();
    fake.log();
    fake.world.lock().unwrap().monitors.remove(0);
    let mut last = Ok(());
    for _ in 0..20 {
        last = frame(&engine, u32::MAX).map(drop);
        if last.is_err() {
            break;
        }
    }
    assert_eq!(last, Err("Session ended: Monitor disconnected".into()));
    assert_eq!(fake.log(), ["-Left", "-Shift"]);
    assert_eq!(
        engine.manual_input(SESSION, GRANT, generation, &click()),
        Err("Session ended: Monitor disconnected".into())
    );
}

#[test]
fn a_failure_of_the_capture_is_not_the_end() {
    let (fake, engine) = computer();
    engine.begin_display_share(true, SESSION, LEFT).unwrap();
    let first = until(&engine, 1, 0);
    fake.world.lock().unwrap().broken = Some(Lost::Trouble("The driver restarted".into()));
    fake.world.lock().unwrap().colour = 77;
    assert_ne!(until(&engine, 1, first.number).jpeg, first.jpeg);
}

#[test]
fn stopping_ends_everything_at_once() {
    let (fake, engine, generation) = controlled();
    engine
        .manual_input(SESSION, GRANT, generation, &down())
        .unwrap();
    fake.log();
    let number = until(&engine, 1, 0).number;
    thread::scope(|scope| {
        let waiting = scope.spawn(|| frame(&engine, number).map(drop));
        thread::sleep(Duration::from_millis(50));
        let began = Instant::now();
        engine.stop();
        assert_eq!(
            waiting.join().unwrap(),
            Err("Session ended: Stopped".into())
        );
        assert!(began.elapsed() < Duration::from_millis(100));
    });
    assert_eq!(fake.log(), ["-Left", "-Shift"]);
    assert_eq!(engine.shared_area(), None);
    assert_eq!(frame(&engine, 0).map(drop), Err("Session ended".into()));
    let grabs = fake.world.lock().unwrap().grabs;
    fake.world.lock().unwrap().colour = 50;
    thread::sleep(Duration::from_millis(100));
    assert_eq!(fake.world.lock().unwrap().grabs, grabs);
}
