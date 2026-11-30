using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

class LumeTestDocument
{
    [STAThread]
    static void Main()
    {
        string directory = Environment.GetEnvironmentVariable("RUNNER_TEMP");
        using (var form = new Form())
        using (var field = new TextBox())
        {
            form.Text = "LUME QA blank test document";
            form.Size = new Size(650, 420);
            form.StartPosition = FormStartPosition.CenterScreen;
            field.Multiline = true;
            field.Dock = DockStyle.Fill;
            field.BackColor = Color.FromArgb(24, 152, 91);
            field.MouseDown += (sender, args) => File.WriteAllText(Path.Combine(directory, "lume-test-click"), "click");
            field.TextChanged += (sender, args) => File.WriteAllText(Path.Combine(directory, "lume-test-text"), field.Text);
            form.Controls.Add(field);
            form.Shown += (sender, args) => File.WriteAllText(Path.Combine(directory, "lume-test-shown"), "ready");
            Application.Run(form);
        }
    }
}
