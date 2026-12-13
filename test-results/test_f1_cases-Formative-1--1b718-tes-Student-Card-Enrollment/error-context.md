# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: test_f1_cases.spec.mjs >> Formative 1 - Subteam B Test Cases (T16-T24) >> TC-36: Enrollment with student_info creates Student+Card+Enrollment
- Location: test_f1_cases.spec.mjs:387:3

# Error details

```
Test timeout of 30000ms exceeded.
```

# Page snapshot

```yaml
- generic [ref=e3]:
  - complementary [ref=e4]:
    - button "TI Account" [ref=e6]:
      - generic [ref=e7]: TI
      - generic [ref=e8]: Account
    - navigation [ref=e9]:
      - link "Tracking" [ref=e10] [cursor=pointer]:
        - /url: ""
      - link "Activity" [ref=e14] [cursor=pointer]:
        - /url: /activity
      - link "Courses" [ref=e18] [cursor=pointer]:
        - /url: /courses
      - link "Encode Card" [ref=e22] [cursor=pointer]:
        - /url: /encode
  - dialog "Account" [ref=e26]
  - generic [ref=e27]:
    - generic [ref=e28]:
      - img "CPU Logo" [ref=e29]
      - heading "Centralian Attendance & Timestamping System" [level=1] [ref=e30]
      - button "Log out" [ref=e31]
    - main [ref=e32]:
      - generic [ref=e33]:
        - generic [ref=e34]:
          - generic [ref=e35]:
            - combobox [ref=e36]:
              - option "Course" [disabled] [selected]
            - combobox [disabled] [ref=e37]:
              - option "Stub Code" [disabled] [selected]
          - generic [ref=e39]:
            - combobox [ref=e40]:
              - option "Start Scanning" [selected]
              - option "Start Registration"
            - button "Start" [disabled] [ref=e41]
        - table [ref=e43]:
          - rowgroup [ref=e44]:
            - row [ref=e45]:
              - columnheader "Student Name" [ref=e46]
              - columnheader "Status" [ref=e47]
          - rowgroup
```