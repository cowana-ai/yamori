package billing;

@RestController
@RequestMapping("/billing")
public class BillingController {
  @GetMapping("/invoices/{id}")
  public String invoice(String id) { return id; }
}
