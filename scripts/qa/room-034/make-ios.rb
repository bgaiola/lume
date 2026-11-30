require 'xcodeproj'
require 'fileutils'
out = File.expand_path(ARGV.fetch(0))
src = File.expand_path(File.join(__dir__, 'PhoneFlow.swift'))
FileUtils.mkdir_p(out)
Dir.chdir(out) do
  File.write('main.swift', "import UIKit\nclass TestDelegate: UIResponder, UIApplicationDelegate {}\nUIApplicationMain(CommandLine.argc, CommandLine.unsafeArgv, nil, NSStringFromClass(TestDelegate.self))\n")
  FileUtils.cp(src, 'PhoneFlow.swift')
  project = Xcodeproj::Project.new('Room.xcodeproj')
  launcher = project.new_target(:application, 'QALauncher', :ios, '16.0')
  tests = project.new_target(:ui_test_bundle, 'PhoneFlow', :ios, '16.0')
  launcher.add_file_references([project.main_group.new_file('main.swift')])
  tests.add_file_references([project.main_group.new_file('PhoneFlow.swift')])
  tests.add_dependency(launcher)
  [launcher,tests].each do |target|
    target.build_configurations.each do |conf|
      s = conf.build_settings
      s['GENERATE_INFOPLIST_FILE']='YES'
      s['PRODUCT_BUNDLE_IDENTIFIER']="es.lume.qa.#{target.name.downcase}"
      s['SWIFT_VERSION']='5.0'
      s['TARGETED_DEVICE_FAMILY']='1'
      s['TEST_TARGET_NAME']='QALauncher' if target==tests
    end
  end
  project.save
  scheme = Xcodeproj::XCScheme.new
  scheme.add_build_target(launcher)
  scheme.add_test_target(tests)
  scheme.set_launch_target(launcher)
  scheme.save_as('Room.xcodeproj','Room',true)
end
