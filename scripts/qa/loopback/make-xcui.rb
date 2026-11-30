require 'xcodeproj'
require 'fileutils'

Dir.mkdir('Ui') unless Dir.exist?('Ui')
Dir.chdir('Ui') do
  File.write('main.swift', "import AppKit\nlet a = NSApplication.shared\na.run()\n")
  FileUtils.cp('../MacConsentFlow.swift', '.')
  project = Xcodeproj::Project.new('Proof.xcodeproj')
  launcher = project.new_target(:application, 'LocalLauncher', :osx, '13.0')
  launcher.add_file_references([project.main_group.new_file('main.swift')])
  tests = project.new_target(:ui_test_bundle, 'LumeUITests', :osx, '13.0')
  tests.add_file_references([project.main_group.new_file('MacConsentFlow.swift')])
  tests.add_dependency(launcher)
  [launcher, tests].each do |target|
    target.build_configurations.each do |conf|
      conf.build_settings['GENERATE_INFOPLIST_FILE'] = 'YES'
      conf.build_settings['PRODUCT_BUNDLE_IDENTIFIER'] = "es.lume.qa." + target.name.downcase
      conf.build_settings['SWIFT_VERSION'] = '5.0'
      conf.build_settings['CODE_SIGN_STYLE'] = 'Manual'
      conf.build_settings['CODE_SIGN_IDENTITY'] = '-'
      conf.build_settings['ENABLE_HARDENED_RUNTIME'] = 'NO' if target == launcher
      conf.build_settings['TEST_TARGET_NAME'] = 'LocalLauncher' if target == tests
    end
  end
  project.save
  scheme = Xcodeproj::XCScheme.new
  scheme.add_build_target(launcher)
  scheme.add_test_target(tests)
  scheme.set_launch_target(launcher)
  scheme.save_as('Proof.xcodeproj', 'Proof', true)
end
