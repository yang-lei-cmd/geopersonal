import win32com.client, os
src = os.path.abspath(r"E:\geo\GEO_分析报告.docx")
dst = os.path.abspath(r"E:\geo\GEO_分析报告.pdf")
word = win32com.client.Dispatch("Word.Application")
word.Visible = False
try:
    doc = word.Documents.Open(src)
    doc.SaveAs(dst, FileFormat=17)
    doc.Close()
    print("PDF OK:", dst, os.path.getsize(dst))
finally:
    word.Quit()
