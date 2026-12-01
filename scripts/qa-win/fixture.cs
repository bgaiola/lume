using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

class LumeTestDocument
{
    [STAThread]
    static void Main(string[] arguments)
    {
        string directory = Environment.GetEnvironmentVariable("RUNNER_TEMP");
        using (var form = new Form())
        using (var field = new TextBox())
        using (var clock = new System.Windows.Forms.Timer())
        {
            bool second = arguments.Length > 0;
            form.Text = second ? "Second QA application" : "Attended QA fixture";
            form.Size = new Size(650, 420);
            form.StartPosition = FormStartPosition.CenterScreen;
            field.Multiline = true;
            field.Dock = DockStyle.Fill;
            field.BackColor = second ? Color.FromArgb(30,40,220) : Color.FromArgb(200,40,40);
            clock.Interval = 700;
            clock.Tick += (sender, a) => {if (!second) field.BackColor = field.BackColor.R > 100 ? Color.FromArgb(32,185,66) : Color.FromArgb(200,40,40);};
            clock.Start();
            field.MouseDown += (sender, args) => File.WriteAllText(Path.Combine(directory, "qa-click.txt"), "clicked");
            field.TextChanged += (sender, args) => File.WriteAllText(Path.Combine(directory, "qa-field.txt"), field.Text);
            form.Controls.Add(field);
            form.Shown += (sender, args) => File.WriteAllText(Path.Combine(directory, second ? "qa-second.txt" : "qa-fixture.txt"), "ready");
            Application.Run(form);
        }
    }
}
