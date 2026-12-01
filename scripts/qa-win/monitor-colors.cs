using System;
using System.Drawing;
using System.Windows.Forms;
class PaintedDocument {
    [STAThread] static void Main(string[] args) {
        using (var form = new Form())
        using (var clock = new System.Windows.Forms.Timer()) {
            bool blue = args.Length > 0 && args[0] == "blue";
            form.Text = blue ? "Second QA document (blue)" : "First QA document (red/green)";
            form.FormBorderStyle = FormBorderStyle.None;
            form.WindowState = FormWindowState.Maximized;
            form.TopMost = true;
            form.BackColor = blue ? Color.Blue : Color.Red;
            if (!blue) {
                clock.Interval = 700;
                clock.Tick += (s,e) => form.BackColor = form.BackColor.R == 255 ? Color.Lime : Color.Red;
                clock.Start();
            }
            Application.Run(form);
        }
    }
}
